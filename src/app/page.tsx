import { Dialer } from "@/components/dialer";
import { SignInForm } from "@/components/sign-in-form";
import { getApprovedUser } from "@/lib/auth/approved-user";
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

  const user = await getApprovedUser();
  if (user) return <Dialer email={user.email} />;

  return (
    <main className="sign-in-page">
      <section className="sign-in-intro">
        <p className="eyebrow">Campaign call desk</p>
        <h1>One clear line to the next conversation.</h1>
        <p>Sign in with an approved email address. No password required.</p>
      </section>
      <section className="sign-in-card">
        <p className="eyebrow">Volunteer access</p>
        <h2>Send your sign-in link</h2>
        <SignInForm />
        <p className="privacy-note">This desk logs the number called and call length. Conversations are never recorded.</p>
      </section>
    </main>
  );
}
