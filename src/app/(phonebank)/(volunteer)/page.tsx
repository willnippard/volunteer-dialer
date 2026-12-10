import { redirect } from "next/navigation";
import { PasswordForm } from "@/components/password-form";
import { SetupNeededNotice } from "@/components/setup-needed-notice";
import { getServerDictionary } from "@/lib/i18n/server-dictionary";
import { getSession } from "@/lib/auth/session";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { phonebankUrl } from "@/lib/origins";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const dictionary = await getServerDictionary();

  if (!hasPublicSupabaseConfig()) {
    return <SetupNeededNotice dictionary={dictionary.setupNeeded} />;
  }

  const session = await getSession();
  if (session) redirect(phonebankUrl(session.role === "staff" ? "/campaigns" : "/welcome"));

  return (
    <main className="split-page">
      <section className="split-intro">
        <p className="eyebrow">{dictionary.common.eyebrow}</p>
        <h1>{dictionary.signIn.heroTitle}</h1>
        <p className="split-note">{dictionary.signIn.subtitle}</p>
      </section>
      <section className="split-card">
        <p className="eyebrow">{dictionary.signIn.volunteerAccessEyebrow}</p>
        <h2>{dictionary.signIn.signInHeading}</h2>
        <PasswordForm dictionary={dictionary} />
        <p className="privacy-note">{dictionary.signIn.privacyNote}</p>
      </section>
    </main>
  );
}
