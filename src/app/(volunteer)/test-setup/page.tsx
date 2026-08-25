import { redirect } from "next/navigation";
import { Landing } from "@/components/landing";
import { getSession } from "@/lib/auth/session";
import { hasPublicSupabaseConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function TestSetupPage() {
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
  if (!session) redirect("/");
  if (session.role === "admin") redirect("/admin");

  return <Landing />;
}
