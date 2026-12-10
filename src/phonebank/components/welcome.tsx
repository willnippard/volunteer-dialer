import Link from "next/link";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

export function Welcome({ dictionary = getDictionary(DEFAULT_LOCALE) }: { dictionary?: Dictionary }) {
  return (
    <main className="desk-shell start-shell">
      <section className="start-card">
        <p className="eyebrow">{dictionary.common.eyebrow}</p>
        <h1>{dictionary.welcome.heading}</h1>
        <p className="start-note">{dictionary.welcome.note}</p>
        <div className="welcome-actions">
          <Link className="button button--outline button--call" href="/test-setup">
            {dictionary.welcome.testSetupLink}
          </Link>
          <Link className="button button--primary button--call button--hero" href="/tutorial">
            {dictionary.common.readyToGetCalling}
          </Link>
        </div>
      </section>
    </main>
  );
}
