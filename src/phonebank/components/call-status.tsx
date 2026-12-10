import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";
import type { CallStatus } from "@/phonebank/lib/calls/domain";

function clock(seconds: number) {
  const minutes = Math.floor(seconds / 60).toString().padStart(2, "0");
  const remainder = (seconds % 60).toString().padStart(2, "0");
  return `${minutes}:${remainder}`;
}

export function CallStatusRail({
  status,
  elapsedSeconds,
  dictionary = getDictionary(DEFAULT_LOCALE),
  note = dictionary.callStatus.defaultNote,
}: {
  status: CallStatus | "idle" | "ended";
  elapsedSeconds: number;
  dictionary?: Dictionary;
  note?: string;
}) {
  const moving = ["connecting", "ringing", "active", "voicemail_requested"].includes(status);
  const ringing = status === "ringing";
  return (
    <aside className="signal-rail" aria-label={dictionary.callStatus.ariaLabel}>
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
        <p className="eyebrow">{dictionary.callStatus.eyebrow}</p>
        <p
          className={ringing ? "signal-state signal-state--ringing" : "signal-state"}
          role="status"
          aria-live="polite"
        >
          {dictionary.callStatus.labels[status]}
        </p>
      </div>
      {note ? <p className="signal-note">{note}</p> : null}
      <time className="call-timer" dateTime={`PT${elapsedSeconds}S`}>
        {clock(elapsedSeconds)}
      </time>
    </aside>
  );
}
