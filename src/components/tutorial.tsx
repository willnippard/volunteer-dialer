import Link from "next/link";
import { TutorialPreview } from "@/components/tutorial-preview";
import { TUTORIAL_STEPS } from "@/lib/tutorial-steps";

// Each step is its own URL (/tutorial/[step]) rather than client-side
// state, so Next/Back/Skip are real navigations -- the browser's own
// back/forward buttons work, and a step can be linked to directly.
export function Tutorial({ step }: { step: number }) {
  const isLastStep = step === TUTORIAL_STEPS.length;
  const current = TUTORIAL_STEPS[step - 1];

  return (
    <div className="tutorial">
      <p className="eyebrow">
        Step {step} of {TUTORIAL_STEPS.length}
      </p>
      <h1>{current.title}</h1>
      <TutorialPreview highlight={current.highlight} />
      <dl className={current.columns ? "tutorial-list tutorial-list--columns" : "tutorial-list"}>
        {current.items.map((item, index) => (
          <div key={item.term} className={item.span ? "tutorial-item tutorial-item--span" : "tutorial-item"}>
            <dt>
              <span className="tutorial-item-number">{index + 1}</span>
              {item.term}
            </dt>
            <dd>{item.description}</dd>
          </div>
        ))}
      </dl>
      <div className="step-nav">
        <div className="step-nav-back">
          {step > 1 ? (
            <Link className="button button--outline button--call" href={`/tutorial/${step - 1}`}>
              Back
            </Link>
          ) : (
            <Link className="button button--outline button--call" href="/test-setup">
              Return
            </Link>
          )}
        </div>
        <Link className="step-nav-skip step-nav-skip--prominent" href="/dialer">
          Skip tutorial
        </Link>
        <div className="step-nav-forward">
          {isLastStep ? (
            <Link className="button button--primary button--call" href="/dialer">
              Open up your first call
            </Link>
          ) : (
            <Link className="button button--primary button--call" href={`/tutorial/${step + 1}`}>
              Next
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
