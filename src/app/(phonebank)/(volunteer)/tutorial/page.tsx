import { redirect } from "next/navigation";
import { SetupNeededNotice } from "@/components/setup-needed-notice";
import { getServerDictionary } from "@/lib/i18n/server-dictionary";
import { getSession } from "@/lib/auth/session";
import { hasPublicSupabaseConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function TutorialPage() {
  const dictionary = await getServerDictionary();

  if (!hasPublicSupabaseConfig()) {
    return <SetupNeededNotice dictionary={dictionary.setupNeeded} />;
  }

  const session = await getSession();
  if (!session) redirect("/");
  if (session.role === "staff") redirect("/campaigns");

  redirect("/tutorial/1");
}
