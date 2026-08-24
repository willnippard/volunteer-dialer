import Link from "next/link";

export function Welcome() {
  return (
    <main className="desk-shell start-shell">
      <section className="start-card">
        <p className="eyebrow">Campaign call desk</p>
        <h1>Welcome to the call desk.</h1>
        <p className="start-note">
          Make a test call to check your mic and speakers, or jump straight into calling.
        </p>
        <div className="welcome-actions">
          <Link className="button button--outline button--call" href="/test-setup">
            Test your setup
          </Link>
          <Link className="button button--primary button--call button--hero" href="/tutorial">
            Ready to get calling?
          </Link>
        </div>
      </section>
    </main>
  );
}
