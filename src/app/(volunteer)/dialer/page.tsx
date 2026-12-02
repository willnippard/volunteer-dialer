import Link from "next/link";
import { redirect } from "next/navigation";
import { Dialer } from "@/components/dialer";
import { SetupNeededNotice } from "@/components/setup-needed-notice";
import { toIntlLocale } from "@/lib/i18n/dictionaries";
import { getLocale } from "@/lib/i18n/locale";
import { getServerDictionary } from "@/lib/i18n/server-dictionary";
import { getSession } from "@/lib/auth/session";
import { CampaignServiceError, getCampaignOrThrow } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { hasCampaignVoicemail } from "@/lib/campaigns/voicemail";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { countRemainingContacts } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";

export const dynamic = "force-dynamic";

export default async function DialerPage() {
  const dictionary = await getServerDictionary();

  if (!hasPublicSupabaseConfig()) {
    return <SetupNeededNotice dictionary={dictionary.setupNeeded} />;
  }

  const session = await getSession();
  if (!session) redirect("/");
  if (session.role !== "volunteer" || !session.campaignId) redirect("/admin");

  // The session outlives the campaign row, so a campaign deleted mid-session
  // leaves a volunteer holding a cookie that points at nothing. Show them a
  // panel explaining that rather than a raw Next.js error page.
  let campaign;
  try {
    campaign = await getCampaignOrThrow(session.campaignId, new SupabaseCampaignRepository());
  } catch (error) {
    if (error instanceof CampaignServiceError) {
      const strings = dictionary.dialer.campaignUnavailable;
      return (
        <main className="centered-page">
          <section className="notice-panel">
            <p className="eyebrow">{strings.eyebrow}</p>
            <h1>{strings.title}</h1>
            <p>
              {error.message} {strings.instructions}
            </p>
            <p>
              <Link className="back-link" href="/">
                {strings.backToSignIn}
              </Link>
            </p>
          </section>
        </main>
      );
    }
    throw error;
  }

  const voicemailAvailable = await hasCampaignVoicemail(session.campaignId);
  // A repeating campaign never runs out, and one with no contacts yet hasn't
  // been finished, so neither gets a count or the all-called celebration.
  const { total, remaining } = await countRemainingContacts(
    session.campaignId,
    new SupabaseContactRepository(),
  );
  const remainingContacts = campaign.repeatContacts || total === 0 ? null : remaining;
  const today = new Date().toLocaleDateString(toIntlLocale(await getLocale()), {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

  return (
    <Dialer
      campaignName={campaign.name}
      today={today}
      callScript={campaign.callScript}
      voicemailAvailable={voicemailAvailable}
      callbacksEnabled={campaign.callbacksEnabled}
      remainingContacts={remainingContacts}
      dictionary={dictionary}
    />
  );
}
