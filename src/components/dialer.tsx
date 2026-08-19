"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CallControls } from "@/components/call-controls";
import { CallStatusRail } from "@/components/call-status";
import { NumberEntry } from "@/components/number-entry";
import type { CallStatus, VoicemailState } from "@/lib/calls/domain";
import { normalizeCanadianNumber } from "@/lib/phone";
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
    token?: string;
    error?: string;
  };
}

export function Dialer({ device }: { device?: VoiceDeviceAdapter }) {
  const [voiceDevice] = useState<VoiceDeviceAdapter>(() => device || createVoiceDeviceAdapter());

  const [number, setNumber] = useState("");
  const [call, setCall] = useState<PublicCall | null>(null);
  const [starting, setStarting] = useState(false);
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const handedOffSessionIds = useRef(new Set<string>());
  const outputDeviceId = useRef<string | undefined>(undefined);
  const phone = useMemo(() => normalizeCanadianNumber(number), [number]);
  const busy = starting || (call ? guardedStatuses.has(call.status) : false);
  const callId = call?.id;
  const callStatus = call?.status;

  useEffect(() => {
    if (!busy) return;
    const protect = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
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
        if (terminalStatuses.has(result.call.status)) voiceDevice.disconnect();
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [callId, callStatus, voiceDevice]);

  useEffect(() => () => voiceDevice.destroy(), [voiceDevice]);

  function updateNumber(value: string) {
    const parsed = normalizeCanadianNumber(value);
    setNumber(parsed.ok ? parsed.display : value);
    setError(null);
  }

  async function cancelServerCall(sessionId: string) {
    await fetch(`/api/calls/${sessionId}/hangup`, { method: "POST" }).catch(() => undefined);
  }

  async function startCall() {
    if (!phone.ok || busy) return;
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
        body: JSON.stringify({ destination: phone.e164, idempotencyKey: crypto.randomUUID() }),
      });
      const result = await readJson(response);
      if (!response.ok || !result.call || !result.token) {
        throw new Error(result.error || "The call could not start.");
      }

      setCall(result.call);
      const sessionId = result.call.id;
      reservedSessionId = sessionId;
      await voiceDevice.connect({
        token: result.token,
        callSessionId: sessionId,
        outputDeviceId: outputDeviceId.current,
        handlers: {
          onAccepted: () => void dialRecipient(sessionId),
          onDisconnected: () => {
            if (handedOffSessionIds.current.delete(sessionId)) return;
            void cancelServerCall(sessionId);
            setCall((current) =>
              current?.id === sessionId && !terminalStatuses.has(current.status)
                ? { ...current, status: "completed", endedAt: new Date().toISOString() }
                : current,
            );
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
    } finally {
      setStarting(false);
    }
  }

  async function dialRecipient(sessionId: string) {
    const response = await fetch(`/api/calls/${sessionId}/dial`, { method: "POST" });
    const result = await readJson(response);
    if (!response.ok || !result.call) {
      setError(result.error || "The number could not be dialed.");
      void cancelServerCall(sessionId);
      voiceDevice.disconnect();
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
    setCall(null);
    setNumber("");
    setMuted(false);
    setElapsedSeconds(0);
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
  }

  function reset() {
    setCall(null);
    setNumber("");
    setMuted(false);
    setElapsedSeconds(0);
    setError(null);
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
          <div className="workspace-heading">
            <p className="eyebrow">Next call</p>
            <h1>Who are you calling?</h1>
          </div>
          <NumberEntry value={number} disabled={busy} valid={phone.ok} onChange={updateNumber} />

          {error ? (
            <p className="call-error" role="alert">
              {error}
            </p>
          ) : null}

          {!call || terminalStatuses.has(call.status) ? (
            <div className="primary-action-row">
              {call ? (
                <button className="button button--primary" type="button" onClick={reset}>
                  Next number
                </button>
              ) : (
                <button
                  className="button button--primary button--call"
                  type="button"
                  disabled={!phone.ok || starting}
                  onClick={startCall}
                >
                  {starting ? "Starting call" : "Start call"}
                </button>
              )}
            </div>
          ) : call.status === "voicemail_playing" ? (
            <div className="handoff-complete">
              <p>Voicemail is playing</p>
              <span>You are free to move to the next person. Twilio will finish the message.</span>
              <button className="button button--primary" type="button" onClick={reset}>
                Next number
              </button>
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
        </div>
      </section>
    </main>
  );
}
