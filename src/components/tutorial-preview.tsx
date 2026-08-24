import { CallStatusRail } from "@/components/call-status";
import type { CallStatus } from "@/lib/calls/domain";

export type TutorialPreviewHighlight = "start" | "review" | "controls" | "feedback";

// What the status rail actually reads at each point in the real flow --
// still "Ready" while reviewing a contact (nothing's dialing yet), active
// only once the call really connects, then ended once it's over.
const RAIL_STATE: Record<TutorialPreviewHighlight, { status: CallStatus | "idle"; elapsedSeconds: number }> = {
  start: { status: "idle", elapsedSeconds: 0 },
  review: { status: "idle", elapsedSeconds: 0 },
  controls: { status: "active", elapsedSeconds: 47 },
  feedback: { status: "completed", elapsedSeconds: 47 },
};

// Numbered to match the text list's own numbering (tutorial-steps.ts item
// order) so each explanation points at exactly one spot on the mock, like a
// legend on a diagram. Hand-kept in sync with that order -- there's no
// shared data to derive it from, since where a number lands here is a
// layout decision the item list doesn't know about.
function Badge({ n }: { n: number }) {
  return <span className="tutorial-preview-badge">{n}</span>;
}

// A stand-in for the real call console, not the real components -- but
// built to match what each real screen actually shows, not an invented
// approximation. The status rail is the one actual shared component (so
// it's pixel-accurate, note text included); everything else reuses
// .button classes to look authentic. Decorative (aria-hidden) so it never
// competes with the real step text.
//
// Only the one workspace state that matches the current step renders --
// the real app never shows Next Contact, the contact card, call controls,
// and the wrap-up form all at once, so neither should this.
export function TutorialPreview({ highlight }: { highlight: TutorialPreviewHighlight }) {
  const rail = RAIL_STATE[highlight];

  return (
    <div className="tutorial-preview" aria-hidden="true">
      <div className={highlight === "start" ? "tutorial-preview-rail tutorial-preview-rail--active" : "tutorial-preview-rail"}>
        {highlight === "start" && <Badge n={1} />}
        <CallStatusRail status={rail.status} elapsedSeconds={rail.elapsedSeconds} />
      </div>

      <div className="tutorial-preview-workspace">
        {highlight === "start" ? (
          <div className="tutorial-preview-focus">
            <Badge n={2} />
            <span className="button button--primary button--call">Next Contact</span>
          </div>
        ) : highlight === "review" ? (
          <div className="tutorial-preview-section">
            <div className="tutorial-preview-focus">
              <Badge n={1} />
              <div>
                <p className="eyebrow">Next contact</p>
                <p className="tutorial-preview-name">Jane D.</p>
                <dl className="tutorial-preview-details">
                  <div>
                    <dt>Member status</dt>
                    <dd>Member</dd>
                  </div>
                  <div>
                    <dt>Location</dt>
                    <dd>Toronto, ON</dd>
                  </div>
                </dl>
              </div>
            </div>
            <div className="tutorial-preview-focus">
              <Badge n={2} />
              <span className="tutorial-preview-disclosure">▸ Call script</span>
            </div>
            <div className="tutorial-preview-buttons">
              <div className="tutorial-preview-focus">
                <Badge n={3} />
                <span className="button button--primary button--call">Call</span>
              </div>
              <div className="tutorial-preview-focus">
                <Badge n={4} />
                <span className="button button--quiet">Skip — return to pool</span>
              </div>
            </div>
          </div>
        ) : highlight === "controls" ? (
          <div className="tutorial-preview-buttons tutorial-preview-buttons--stacked">
            <div className="tutorial-preview-focus">
              <Badge n={1} />
              <span className="button button--quiet">Mute</span>
            </div>
            <div className="tutorial-preview-focus">
              <Badge n={2} />
              <span className="button button--voicemail">Leave voicemail</span>
            </div>
            <div className="tutorial-preview-focus">
              <Badge n={3} />
              <span className="button button--danger">Hang up</span>
            </div>
          </div>
        ) : (
          <div className="tutorial-preview-section">
            <div className="tutorial-preview-focus">
              <Badge n={1} />
              <span className="tutorial-preview-field">
                <span className="tutorial-preview-label">Outcome</span>
                <span className="tutorial-preview-input">Reached</span>
              </span>
            </div>
            <div className="tutorial-preview-focus">
              <Badge n={2} />
              <span className="tutorial-preview-field">
                <span className="tutorial-preview-label">Notes</span>
                <span className="tutorial-preview-input tutorial-preview-input--tall" />
              </span>
            </div>
            <div className="tutorial-preview-focus">
              <Badge n={3} />
              <span className="button button--primary">Submit and continue</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
