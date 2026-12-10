import { redirect } from "next/navigation";
import { SetupNeededNotice } from "@/components/setup-needed-notice";
import { Tutorial } from "@/phonebank/components/tutorial";
import { getServerDictionary } from "@/lib/i18n/server-dictionary";
import { getSession } from "@/lib/auth/session";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { TUTORIAL_STEPS } from "@/phonebank/lib/tutorial-steps";

export const dynamic = "force-dynamic";

export default async function TutorialStepPage({ params }: { params: Promise<{ step: string }> }) {
  const dictionary = await getServerDictionary();

  if (!hasPublicSupabaseConfig()) {
    return <SetupNeededNotice dictionary={dictionary.setupNeeded} />;
  }

  const session = await getSession();
  if (!session) redirect("/");
  if (session.role === "staff") redirect("/campaigns");

  const { step: stepParam } = await params;
  const step = Number(stepParam);
  if (!Number.isInteger(step) || step < 1 || step > TUTORIAL_STEPS.length) {
    redirect("/tutorial/1");
  }

  return (
    <main className="desk-shell start-shell">
      <section className="start-card">
        <Tutorial step={step} dictionary={dictionary} />
      </section>
    </main>
  );
}
