import { redirect } from "next/navigation";
import { Tutorial } from "@/components/tutorial";
import { getSession } from "@/lib/auth/session";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { TUTORIAL_STEPS } from "@/lib/tutorial-steps";

export const dynamic = "force-dynamic";

export default async function TutorialStepPage({ params }: { params: Promise<{ step: string }> }) {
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

  const { step: stepParam } = await params;
  const step = Number(stepParam);
  if (!Number.isInteger(step) || step < 1 || step > TUTORIAL_STEPS.length) {
    redirect("/tutorial/1");
  }

  return (
    <main className="desk-shell start-shell">
      <section className="start-card">
        <Tutorial step={step} />
      </section>
    </main>
  );
}
