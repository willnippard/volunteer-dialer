import { redirect } from "next/navigation";
import { PasswordForm } from "@/components/password-form";
import { getSession } from "@/lib/auth/session";
import { hasPublicSupabaseConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  if (!hasPublicSupabaseConfig()) {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Setup needed</p>
          <h1>Connect the call desk.</h1>
          <p>Add the Supabase and Twilio settings described in the README, then reload this page.</p>
        </section>
      </main>
    );
  }

  const session = await getSession();
  if (session) redirect(session.role === "admin" ? "/admin" : "/welcome");

  return (
    <main className="split-page">
      <section className="split-intro">
        <p className="eyebrow">Campaign call desk</p>
        <h1>One clear line to the next conversation.</h1>
        <p className="split-note">Enter the shared call desk password to continue.</p>
      </section>
      <section className="split-card">
        <p className="eyebrow">Volunteer access</p>
        <h2>Sign in</h2>
        <PasswordForm />
        <p className="privacy-note">This desk logs the number called and call length. Conversations are never recorded.</p>
      </section>
    </main>
  );
}
