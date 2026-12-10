import Link from "next/link";

export function NotAuthorized({
  eyebrow,
  message,
  backHref,
  backLabel,
}: {
  eyebrow: string;
  message: string;
  backHref: string;
  backLabel: string;
}) {
  return (
    <main className="centered-page">
      <section className="notice-panel">
        <p className="eyebrow">{eyebrow}</p>
        <h1>Not authorized.</h1>
        <p>{message}</p>
        <p>
          <Link className="back-link" href={backHref}>{backLabel}</Link>
        </p>
      </section>
    </main>
  );
}
