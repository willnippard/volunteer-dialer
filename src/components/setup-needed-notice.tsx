import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

export function SetupNeededNotice({
  dictionary = getDictionary(DEFAULT_LOCALE).setupNeeded,
}: {
  dictionary?: Dictionary["setupNeeded"];
}) {
  return (
    <main className="centered-page">
      <section className="notice-panel">
        <p className="eyebrow">{dictionary.eyebrow}</p>
        <h1>{dictionary.title}</h1>
        <p>{dictionary.body}</p>
      </section>
    </main>
  );
}
