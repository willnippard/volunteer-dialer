import Link from "next/link";
import { TutorialPreview } from "@/phonebank/components/tutorial-preview";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";
import { TUTORIAL_STEPS } from "@/phonebank/lib/tutorial-steps";

// Each step is its own URL (/tutorial/[step]) rather than client-side
// state, so Next/Back/Skip are real navigations -- the browser's own
// back/forward buttons work, and a step can be linked to directly.
export function Tutorial({
  step,
  dictionary = getDictionary(DEFAULT_LOCALE),
}: {
  step: number;
  dictionary?: Dictionary;
}) {
  const meta = TUTORIAL_STEPS[step - 1];
  const content = dictionary.tutorial.steps[step - 1];
  const isLastStep = step === TUTORIAL_STEPS.length;

  return (
    <div className="tutorial">
      <p className="eyebrow">
        {dictionary.tutorial.stepOf
          .replace("{step}", String(step))
          .replace("{total}", String(TUTORIAL_STEPS.length))}
      </p>
      <h1>{content.title}</h1>
      <TutorialPreview highlight={meta.highlight} dictionary={dictionary} />
      <dl className={meta.columns ? "tutorial-list tutorial-list--columns" : "tutorial-list"}>
        {content.items.map((item, index) => (
          <div
            key={item.term}
            className={meta.itemSpans?.[index] ? "tutorial-item tutorial-item--span" : "tutorial-item"}
          >
            <dt>
              <span className="tutorial-item-number">{index + 1}</span>
              {item.term}
            </dt>
            <dd>{item.description}</dd>
          </div>
        ))}
      </dl>
      {meta.showsFieldsVaryNote ? (
        <p className="tutorial-note">{dictionary.tutorial.fieldsVaryNote}</p>
      ) : null}
      <div className="step-nav">
        <div className="step-nav-back">
          {step > 1 ? (
            <Link className="button button--outline button--call" href={`/tutorial/${step - 1}`}>
              {dictionary.tutorial.back}
            </Link>
          ) : (
            <Link className="button button--outline button--call" href="/test-setup">
              {dictionary.tutorial.return}
            </Link>
          )}
        </div>
        <Link className="step-nav-skip step-nav-skip--prominent" href="/dialer">
          {dictionary.tutorial.skipTutorial}
        </Link>
        <div className="step-nav-forward">
          {isLastStep ? (
            <Link className="button button--primary button--call" href="/dialer">
              {dictionary.tutorial.openFirstCall}
            </Link>
          ) : (
            <Link className="button button--primary button--call" href={`/tutorial/${step + 1}`}>
              {dictionary.tutorial.next}
            </Link>
          )}
        </div>
      </div>
    </div>
  );
}
