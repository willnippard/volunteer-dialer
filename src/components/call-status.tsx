import type { CallStatus } from "@/lib/calls/domain";

const labels: Record<CallStatus | "idle" | "ended", string> = {
  idle: "Ready",
  preparing: "Preparing",
  connecting: "Connecting",
  ringing: "Ringing",
  active: "Call active",
  voicemail_requested: "Starting voicemail",
  voicemail_playing: "Voicemail is playing",
  completed: "Call ended",
  busy: "Line busy",
  no_answer: "No answer",
  failed: "Call failed",
  canceled: "Call canceled",
  ended: "Call ended",
};

function clock(seconds: number) {
  const minutes = Math.floor(seconds / 60).toString().padStart(2, "0");
  const remainder = (seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${remainder}`;
}

const DEFAULT_NOTE = "One call at a time. Listen for the voicemail beep before handing it off.";

export function CallStatusRail({
  status,
  elapsedSeconds,
  note = DEFAULT_NOTE,
}: {
  status: CallStatus | "idle" | "ended";
  elapsedSeconds: number;
  note?: string;
}) {
  const moving = ["connecting", "ringing", "active", "voicemail_requested"].includes(status);
  const ringing = status === "ringing";
  return (
    <aside className="signal-rail" aria-label="Call status">
      <div className="signal-line" aria-hidden="true">
        <span
          className={
            ringing
              ? "signal-node signal-node--moving signal-node--ringing"
              : moving
                ? "signal-node signal-node--moving"
                : "signal-node"
          }
        />
      </div>
      <div>
        <p className="eyebrow">Signal</p>
        <p
          className={ringing ? "signal-state signal-state--ringing" : "signal-state"}
          role="status"
          aria-live="polite"
        >
          {labels[status]}
        </p>
      </div>
      {note ? <p className="signal-note">{note}</p> : null}
      <time className="call-timer" dateTime={`PT${elapsedSeconds}S`}>
        {clock(elapsedSeconds)}
      </time>
    </aside>
  );
}
