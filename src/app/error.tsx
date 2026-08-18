"use client";

export default function AppError({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="centered-page">
      <section className="notice-panel" role="alert">
        <p className="eyebrow">Connection interrupted</p>
        <h1>The call desk could not load.</h1>
        <p>Check your connection, then try loading the desk again.</p>
        <button className="button button--primary" type="button" onClick={reset}>
          Try again
        </button>
      </section>
    </main>
  );
}
