"use client";

import { useEffect, useRef, useState } from "react";
import { CallControls } from "@/phonebank/components/call-controls";
import { CallScript } from "@/phonebank/components/call-script";
import { CallStatusRail } from "@/phonebank/components/call-status";
import { Confetti } from "@/phonebank/components/confetti";
import { ContactCard, ContactSummary, type PublicContact } from "@/phonebank/components/contact-card";
import { FeedbackForm } from "@/phonebank/components/feedback-form";
import type { CallStatus, VoicemailState } from "@/phonebank/lib/calls/domain";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";
import {
  createVoiceDeviceAdapter,
  type VoiceDeviceAdapter,
} from "@/lib/twilio/browser-device";
import { SimulatedVoiceDevice } from "@/lib/twilio/simulated-device";
import { setSignOutLocked } from "@/lib/ui/sign-out-lock";

interface PublicCall {
  id: string;
  status: CallStatus;
  voicemailState: VoicemailState;
  connectedDurationSeconds: number | null;
  createdAt: string;
  answeredAt: string | null;
  endedAt: string | null;
}

interface OutputSelectingMediaDevices extends MediaDevices {
  selectAudioOutput?: () => Promise<MediaDeviceInfo>;
}

type Phase = "idle" | "reviewing" | "call" | "feedback";

const guardedStatuses = new Set<CallStatus>([
  "preparing",
  "connecting",
  "ringing",
  "active",
  "voicemail_requested",
]);

const terminalStatuses = new Set<CallStatus>([
  "completed",
  "busy",
  "no_answer",
  "failed",
  "canceled",
]);

async function readJson(response: Response) {
  return (await response.json().catch(() => ({}))) as {
    call?: PublicCall;
    contact?: PublicContact;
    available?: boolean;
    remaining?: number;
    token?: string;
    error?: string;
  };
}

export function Dialer({
  device,
  campaignName,
  today,
  callScript,
  voicemailAvailable,
  callbacksEnabled,
  simulatedCalls = false,
  remainingContacts = null,
  dictionary = getDictionary(DEFAULT_LOCALE),
}: {
  device?: VoiceDeviceAdapter;
  campaignName: string;
  today: string;
  callScript: string;
  voicemailAvailable: boolean;
  callbacksEnabled: boolean;
  // A demo or training campaign: calls ring and connect on screen only, with
  // no microphone and no Twilio.
  simulatedCalls?: boolean;
  // null hides the count: a repeating campaign never runs out, and an empty
  // one hasn't been finished.
  remainingContacts?: number | null;
  dictionary?: Dictionary;
}) {
  const strings = dictionary.dialer;
  const [voiceDevice] = useState<VoiceDeviceAdapter>(
    () => device || (simulatedCalls ? new SimulatedVoiceDevice() : createVoiceDeviceAdapter()),
  );

  const [phase, setPhase] = useState<Phase>("idle");
  const [contact, setContact] = useState<PublicContact | null>(null);
  const [call, setCall] = useState<PublicCall | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [starting, setStarting] = useState(false);
  const [skipping, setSkipping] = useState(false);
  // readyToDial flips once the volunteer's mic leg is connected to Twilio.
  // The recipient is dialed automatically at that point (see onAccepted
  // below) so the recipient's phone never rings before the volunteer's line
  // is actually live.
  const [readyToDial, setReadyToDial] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const countVisible = remainingContacts !== null;
  const [remaining, setRemaining] = useState(remainingContacts ?? 0);
  const allCalled = countVisible && remaining === 0;
  const handedOffSessionIds = useRef(new Set<string>());
  const outputDeviceId = useRef<string | undefined>(undefined);
  // Guards against onAccepted firing more than once and dialing the
  // recipient's real phone twice.
  const dialInFlight = useRef(false);
  // claim_next_campaign_contact marks a contact permanently claimed with no reclaim
  // path, so a double-claim burns a real contact. `busy`/`claiming` are only
  // read from the render closure, which isn't enough to stop a second rapid
  // click (or a second tab) from firing before the first claim's state
  // update re-renders and disables the button. This ref is set synchronously
  // before the async claim starts and cleared when it settles, so a second
  // call while one is already in flight is a no-op regardless of render
  // timing.
  const claimInFlight = useRef(false);
  const busy =
    starting || claiming || skipping || (call ? guardedStatuses.has(call.status) : false);
  const callId = call?.id;
  const callStatus = call?.status;

  useEffect(() => {
    // Arm whenever there is a claimed contact in flight (reviewing, on a
    // call, or awaiting feedback), not just while `busy`. claim_next_campaign_contact
    // marks the contact `contacted = true` the moment it's claimed, with no
    // reclaim path, so an accidental refresh/close during review or while
    // feedback is pending would otherwise silently burn the contact with no
    // interaction record and no warning to the volunteer.
    if (!busy && phase === "idle") return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [busy, phase]);

  useEffect(() => {
    // The sign-out button lives in the global nav, so tell it to lock itself
    // for as long as signing out would strand a call.
    setSignOutLocked(busy);
    return () => setSignOutLocked(false);
  }, [busy]);

  useEffect(() => {
    if (!call?.answeredAt || terminalStatuses.has(call.status)) return;
    const started = new Date(call.answeredAt).getTime();
    const tick = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - started) / 1000)));
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [call?.answeredAt, call?.status]);

  useEffect(() => {
    if (!callId || !callStatus || terminalStatuses.has(callStatus) || callStatus === "voicemail_playing") return;
    const timer = window.setInterval(async () => {
      const response = await fetch(`/api/calls/${callId}`, { cache: "no-store" });
      if (!response.ok) return;
      const result = await readJson(response);
      if (result.call) {
        setCall(result.call);
        if (terminalStatuses.has(result.call.status)) {
          voiceDevice.disconnect();
          setPhase("feedback");
        }
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [callId, callStatus, voiceDevice]);

  useEffect(() => () => voiceDevice.destroy(), [voiceDevice]);

  async function nextContact() {
    if (busy || claimInFlight.current) return;
    claimInFlight.current = true;
    setClaiming(true);
    setError(null);
    try {
      const response = await fetch("/api/contacts/next", { method: "POST" });
      const result = await readJson(response);
      if (!response.ok) throw new Error(result.error || strings.errors.nextContactFailed);
      if (typeof result.remaining === "number") setRemaining(result.remaining);
      if (!result.contact) {
        // Nobody left is the finish line, not a failure: the idle screen
        // swaps to the celebration once `remaining` reaches zero.
        if (!countVisible || result.remaining !== 0) setError(strings.errors.noContactsAvailable);
        return;
      }
      setContact(result.contact);
      setPhase("reviewing");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : strings.errors.nextContactFailed);
    } finally {
      claimInFlight.current = false;
      setClaiming(false);
    }
  }

  async function skipCurrentContact() {
    if (!contact || skipping || busy) return;
    setSkipping(true);
    setError(null);
    try {
      const response = await fetch(`/api/contacts/${contact.id}/skip`, { method: "POST" });
      const result = await readJson(response);
      if (!response.ok) throw new Error(result.error || strings.errors.skipFailed);
      if (typeof result.remaining === "number") setRemaining(result.remaining);
      reset();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : strings.errors.skipFailed);
    } finally {
      setSkipping(false);
    }
  }

  async function cancelServerCall(sessionId: string) {
    await fetch(`/api/calls/${sessionId}/hangup`, { method: "POST" }).catch(() => undefined);
  }

  async function startCall() {
    if (!contact || busy) return;

    // Checked before anything is reserved: a browser that can't dial would
    // otherwise burn the contact on a call session that can never connect,
    // leaving the volunteer unable to hand them back with Skip.
    if (!voiceDevice.isSupported()) {
      setError(strings.errors.browserUnsupported);
      return;
    }

    // Synchronous, and deliberately the last thing before the first await: the
    // getUserMedia prompt below spends the tap's user gesture, and Safari
    // won't let the Device (or its AudioContext) be created after that.
    voiceDevice.prepare();

    setStarting(true);
    setError(null);
    let reservedSessionId: string | null = null;
    try {
      // A simulated call has no audio, so it doesn't ask for the microphone.
      if (!simulatedCalls) {
        const mediaDevices = navigator.mediaDevices as OutputSelectingMediaDevices;
        const stream = await mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());

        if (!outputDeviceId.current && typeof mediaDevices.selectAudioOutput === "function") {
          const output = await mediaDevices.selectAudioOutput();
          outputDeviceId.current = output.deviceId;
        }
      }

      const response = await fetch("/api/calls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contactId: contact.id, idempotencyKey: crypto.randomUUID() }),
      });
      const result = await readJson(response);
      if (!response.ok || !result.call || !result.token) {
        throw new Error(result.error || strings.errors.callCouldNotStart);
      }

      setCall(result.call);
      setPhase("call");
      const sessionId = result.call.id;
      reservedSessionId = sessionId;
      await voiceDevice.connect({
        token: result.token,
        callSessionId: sessionId,
        outputDeviceId: outputDeviceId.current,
        handlers: {
          onAccepted: () => {
            setReadyToDial(true);
            if (dialInFlight.current) return;
            dialInFlight.current = true;
            void dialRecipient(sessionId).finally(() => {
              dialInFlight.current = false;
            });
          },
          onDisconnected: () => {
            if (handedOffSessionIds.current.delete(sessionId)) return;
            void cancelServerCall(sessionId);
            setCall((current) =>
              current?.id === sessionId && !terminalStatuses.has(current.status)
                ? { ...current, status: "completed", endedAt: new Date().toISOString() }
                : current,
            );
            setPhase("feedback");
          },
          onError: (message) => setError(message || strings.errors.browserCallInterrupted),
          onReconnecting: () => setError(dictionary.common.reconnecting),
          onReconnected: () => setError(null),
          onTokenWillExpire: () => void refreshToken(sessionId),
        },
      });
    } catch (caught) {
      if (reservedSessionId) await cancelServerCall(reservedSessionId);
      setError(
        caught instanceof DOMException && caught.name === "NotAllowedError"
          ? strings.errors.micRequired
          : caught instanceof Error
            ? caught.message
            : strings.errors.callCouldNotStart,
      );
      setCall(null);
      setPhase("reviewing");
    } finally {
      setStarting(false);
    }
  }

  async function dialRecipient(sessionId: string) {
    const response = await fetch(`/api/calls/${sessionId}/dial`, { method: "POST" });
    const result = await readJson(response);
    if (!response.ok || !result.call) {
      setError(result.error || strings.errors.numberCouldNotBeDialed);
      void cancelServerCall(sessionId);
      voiceDevice.disconnect();
      setPhase("feedback");
      return;
    }
    setCall(result.call);
  }

  async function refreshToken(sessionId: string) {
    const response = await fetch(`/api/calls/${sessionId}/token`, { method: "POST" });
    const result = await readJson(response);
    if (response.ok && result.token) voiceDevice.updateToken(result.token);
  }

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    voiceDevice.setMuted(next);
  }

  async function leaveVoicemail() {
    if (!call || call.status !== "active") return;
    setCall({ ...call, status: "voicemail_requested", voicemailState: "requested" });
    setError(null);
    const response = await fetch(`/api/calls/${call.id}/voicemail`, { method: "POST" });
    const result = await readJson(response);
    if (!response.ok || !result.call) {
      setCall({ ...call, status: "active", voicemailState: "failed" });
      setError(result.error || strings.errors.voicemailCouldNotStart);
      return;
    }
    handedOffSessionIds.current.add(call.id);
    voiceDevice.disconnect();
    setCall(result.call);
    setMuted(false);
    setElapsedSeconds(0);
    setPhase("feedback");
  }

  async function hangUp() {
    if (!call) return;
    void fetch(`/api/calls/${call.id}/hangup`, { method: "POST" });
    voiceDevice.disconnect();
    const answered = ["active", "voicemail_requested", "voicemail_playing"].includes(call.status);
    setCall({
      ...call,
      status: answered ? "completed" : "canceled",
      endedAt: new Date().toISOString(),
    });
    setPhase("feedback");
  }

  async function submitFeedback(input: {
    outcome: string;
    notes: string;
    supportLevel: string;
    updateNeeded: boolean;
    updateNeededNotes: string;
    callbackRequested: boolean;
    callbackDays: string[];
    callbackTimes: string[];
  }) {
    if (!contact) return;
    const response = await fetch(`/api/contacts/${contact.id}/interactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        outcome: input.outcome,
        notes: input.notes || undefined,
        supportLevel: input.supportLevel || undefined,
        callId: call?.id,
        updateNeeded: input.updateNeeded,
        updateNeededNotes: input.updateNeededNotes || undefined,
        callbackRequested: input.callbackRequested,
        callbackDays: input.callbackDays.length > 0 ? input.callbackDays : undefined,
        callbackTimes: input.callbackTimes.length > 0 ? input.callbackTimes : undefined,
      }),
    });
    const result = await readJson(response);
    if (!response.ok) {
      throw new Error(result.error || strings.errors.feedbackCouldNotBeSubmitted);
    }
    reset();
  }

  function reset() {
    setPhase("idle");
    setContact(null);
    setCall(null);
    setMuted(false);
    setElapsedSeconds(0);
    setError(null);
    setReadyToDial(false);
  }

  const displayStatus = call?.status || "idle";
  return (
    <main className="desk-shell">
      <header className="desk-header">
        <div>
          <p className="eyebrow">{dictionary.common.eyebrow}</p>
          <p className="desk-title">{strings.pageHeading}</p>
        </div>
      </header>

      {simulatedCalls ? (
        <p className="simulated-calls-note" role="note">
          {strings.simulatedCallsNote}
        </p>
      ) : null}

      <section className="call-console">
        <CallStatusRail status={displayStatus} elapsedSeconds={elapsedSeconds} dictionary={dictionary} />
        <div className="call-workspace">
          {error ? (
            <p className="call-error" role="alert">
              {error}
            </p>
          ) : null}

          {phase === "idle" ? (
            <>
              <div className="campaign-banner">
                <p className="eyebrow">{strings.callingForEyebrow}</p>
                <h2 className="campaign-banner-title">{campaignName}</h2>
                <p className="campaign-banner-date">{today}</p>
                {countVisible && !allCalled ? (
                  <p className="campaign-banner-remaining">
                    {remaining === 1
                      ? strings.remainingOne
                      : strings.remainingMany.replace(
                          "{count}",
                          new Intl.NumberFormat(dictionary.common.intlLocale).format(remaining),
                        )}
                  </p>
                ) : null}
              </div>
              {allCalled ? (
                <section className="all-called" role="status">
                  <Confetti />
                  <p className="eyebrow">{strings.allCalled.eyebrow}</p>
                  <h2>{strings.allCalled.title}</h2>
                  <p>{strings.allCalled.body}</p>
                </section>
              ) : (
                <div className="primary-action-row">
                  <button
                    className="button button--primary button--call"
                    type="button"
                    disabled={claiming}
                    onClick={nextContact}
                  >
                    {claiming ? strings.findingContact : strings.nextContactButton}
                  </button>
                </div>
              )}
            </>
          ) : null}

          {phase === "reviewing" && contact ? (
            <ContactCard
              contact={contact}
              disabled={starting || skipping}
              skipping={skipping}
              onCall={startCall}
              onSkip={skipCurrentContact}
              callScript={callScript}
              dictionary={dictionary}
            />
          ) : null}

          {(phase === "call" || phase === "feedback") && call && contact ? (
            <div className="call-panel">
              <ContactSummary
                contact={contact}
                eyebrow={phase === "call" ? strings.onTheLineWithEyebrow : strings.callEndedWrapUpEyebrow}
                dictionary={dictionary}
              />
              {phase === "call" ? (
                <>
                  <CallScript script={callScript} dictionary={dictionary} />
                  {!readyToDial ? (
                    <div className="dial-gate">
                      <p className="dial-gate-status">{strings.connectingYourLine}</p>
                      <button className="button button--danger" type="button" onClick={hangUp}>
                        {dictionary.callControls.hangUp}
                      </button>
                    </div>
                  ) : call.status === "voicemail_playing" ? (
                    <div className="handoff-complete">
                      <p>{strings.voicemailPlayingTitle}</p>
                      <span>{strings.voicemailPlayingBody}</span>
                    </div>
                  ) : (
                    <CallControls
                      muted={muted}
                      voicemailPending={call.status === "voicemail_requested"}
                      voicemailEnabled={call.status === "active" && voicemailAvailable}
                      onMute={toggleMute}
                      onVoicemail={leaveVoicemail}
                      onHangUp={hangUp}
                      dictionary={dictionary}
                    />
                  )}
                </>
              ) : null}
              <FeedbackForm
                onSubmit={submitFeedback}
                canSubmit={phase === "feedback"}
                callbacksEnabled={callbacksEnabled}
                dictionary={dictionary}
              />
            </div>
          ) : null}
        </div>
      </section>
    </main>
  );
}
