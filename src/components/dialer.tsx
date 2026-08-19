"use client";

import { useEffect, useRef, useState } from "react";
import { CallControls } from "@/components/call-controls";
import { CallScript } from "@/components/call-script";
import { CallStatusRail } from "@/components/call-status";
import { ContactCard, ContactSummary, type PublicContact } from "@/components/contact-card";
import { FeedbackForm } from "@/components/feedback-form";
import type { CallStatus, VoicemailState } from "@/lib/calls/domain";
import {
  createVoiceDeviceAdapter,
  type VoiceDeviceAdapter,
} from "@/lib/twilio/browser-device";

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
    token?: string;
    error?: string;
  };
}

export function Dialer({ device }: { device?: VoiceDeviceAdapter }) {
  const [voiceDevice] = useState<VoiceDeviceAdapter>(() => device || createVoiceDeviceAdapter());

  const [phase, setPhase] = useState<Phase>("idle");
  const [contact, setContact] = useState<PublicContact | null>(null);
  const [call, setCall] = useState<PublicCall | null>(null);
  const [claiming, setClaiming] = useState(false);
  const [starting, setStarting] = useState(false);
  const [skipping, setSkipping] = useState(false);
  // The browser leg connects to Twilio (readyToDial) well before the
  // recipient's phone is actually dialed (recipientDialed) -- these used to
  // be the same instant (dialRecipient fired automatically from
  // onAccepted), which meant the recipient's phone started ringing the
  // moment the volunteer's mic connected, with no chance to get ready.
  const [readyToDial, setReadyToDial] = useState(false);
  const [recipientDialed, setRecipientDialed] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const handedOffSessionIds = useRef(new Set<string>());
  const outputDeviceId = useRef<string | undefined>(undefined);
  // Mirrors claimInFlight below: guards the "Start call" button against a
  // fast double-click dialing the recipient's real phone twice.
  const dialInFlight = useRef(false);
  // claim_next_contact marks a contact permanently claimed with no reclaim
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
    // call, or awaiting feedback), not just while `busy`. claim_next_contact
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
      if (!response.ok) throw new Error(result.error || "The next contact could not be loaded.");
      if (!result.contact) {
        setError(
          "No contacts are available right now. Thanks so much for all your help and please return to the volunteer Zoom call when you're ready.",
        );
        return;
      }
      setContact(result.contact);
      setPhase("reviewing");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The next contact could not be loaded.");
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
      if (!response.ok) {
        const result = await readJson(response);
        throw new Error(result.error || "This contact could not be skipped.");
      }
      reset();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "This contact could not be skipped.");
    } finally {
      setSkipping(false);
    }
  }

  async function cancelServerCall(sessionId: string) {
    await fetch(`/api/calls/${sessionId}/hangup`, { method: "POST" }).catch(() => undefined);
  }

  async function startCall() {
    if (!contact || busy) return;
    setStarting(true);
    setError(null);
    let reservedSessionId: string | null = null;
    try {
      const mediaDevices = navigator.mediaDevices as OutputSelectingMediaDevices;
      const stream = await mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());

      if (!outputDeviceId.current && typeof mediaDevices.selectAudioOutput === "function") {
        const output = await mediaDevices.selectAudioOutput();
        outputDeviceId.current = output.deviceId;
      }

      const response = await fetch("/api/calls", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contactId: contact.id, idempotencyKey: crypto.randomUUID() }),
      });
      const result = await readJson(response);
      if (!response.ok || !result.call || !result.token) {
        throw new Error(result.error || "The call could not start.");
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
          onAccepted: () => setReadyToDial(true),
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
          onError: (message) => setError(message || "The browser call was interrupted."),
          onReconnecting: () => setError("Connection interrupted. Reconnecting…"),
          onReconnected: () => setError(null),
          onTokenWillExpire: () => void refreshToken(sessionId),
        },
      });
    } catch (caught) {
      if (reservedSessionId) await cancelServerCall(reservedSessionId);
      setError(
        caught instanceof DOMException && caught.name === "NotAllowedError"
          ? "Microphone and speaker access are required to make calls."
          : caught instanceof Error
            ? caught.message
            : "The call could not start.",
      );
      setCall(null);
      setPhase("reviewing");
    } finally {
      setStarting(false);
    }
  }

  async function beginCall() {
    if (!call || recipientDialed || dialInFlight.current) return;
    dialInFlight.current = true;
    setRecipientDialed(true);
    await dialRecipient(call.id);
    dialInFlight.current = false;
  }

  async function dialRecipient(sessionId: string) {
    const response = await fetch(`/api/calls/${sessionId}/dial`, { method: "POST" });
    const result = await readJson(response);
    if (!response.ok || !result.call) {
      setError(result.error || "The number could not be dialed.");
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
      setError(result.error || "Voicemail could not start. Stay on the line or hang up.");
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
    dataTeamNotes: string;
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
        dataTeamNotes: input.dataTeamNotes || undefined,
      }),
    });
    const result = await readJson(response);
    if (!response.ok) {
      throw new Error(result.error || "The feedback could not be submitted.");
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
    setRecipientDialed(false);
  }

  const displayStatus = call?.status || "idle";
  return (
    <main className="desk-shell">
      <header className="desk-header">
        <div>
          <p className="eyebrow">Campaign call desk</p>
          <p className="desk-title">Make the next call count.</p>
        </div>
        <div className="user-cluster">
          <form action="/api/auth/sign-out" method="post">
            <button className="text-button" type="submit" disabled={busy}>
              Sign out
            </button>
          </form>
        </div>
      </header>

      <section className="call-console">
        <CallStatusRail status={displayStatus} elapsedSeconds={elapsedSeconds} />
        <div className="call-workspace">
          {error ? (
            <p className="call-error" role="alert">
              {error}
            </p>
          ) : null}

          {phase === "idle" ? (
            <div className="primary-action-row">
              <button
                className="button button--primary button--call"
                type="button"
                disabled={claiming}
                onClick={nextContact}
              >
                {claiming ? "Finding contact" : "Next Contact"}
              </button>
            </div>
          ) : null}

          {phase === "reviewing" && contact ? (
            <ContactCard
              contact={contact}
              disabled={starting || skipping}
              skipping={skipping}
              onCall={startCall}
              onSkip={skipCurrentContact}
            />
          ) : null}

          {(phase === "call" || phase === "feedback") && call && contact ? (
            <div className="call-panel">
              <ContactSummary
                contact={contact}
                eyebrow={phase === "call" ? "On the line with" : "Call ended — wrap up"}
              />
              {phase === "call" ? (
                <>
                  <CallScript />
                  {!readyToDial ? (
                    <div className="dial-gate">
                      <p className="dial-gate-status">Connecting your line…</p>
                      <button className="button button--quiet" type="button" onClick={hangUp}>
                        Cancel
                      </button>
                    </div>
                  ) : !recipientDialed ? (
                    <div className="dial-gate">
                      <button
                        className="button button--primary button--call"
                        type="button"
                        onClick={beginCall}
                      >
                        Start call
                      </button>
                      <button className="button button--quiet" type="button" onClick={hangUp}>
                        Cancel
                      </button>
                    </div>
                  ) : call.status === "voicemail_playing" ? (
                    <div className="handoff-complete">
                      <p>Voicemail is playing</p>
                      <span>
                        You are free to move to the next person. Twilio will finish the message.
                      </span>
                    </div>
                  ) : (
                    <CallControls
                      muted={muted}
                      voicemailPending={call.status === "voicemail_requested"}
                      voicemailEnabled={call.status === "active"}
                      onMute={toggleMute}
                      onVoicemail={leaveVoicemail}
                      onHangUp={hangUp}
                    />
                  )}
                </>
              ) : null}
              <FeedbackForm onSubmit={submitFeedback} canSubmit={phase === "feedback"} />
            </div>
          ) : null}
        </div>
      </section>
    </main>
  );
}
