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
import { listExistingVoicemailObjects } from "@/lib/campaigns/voicemail";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import { hasPublicSupabaseConfig } from "@/lib/config";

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

  // The button is enabled when the campaign has at least one recording with an
  // MP3 actually behind it. Per-contact precision isn't possible here — the page
  // renders before a contact is claimed — and campaign-level presence is exactly
  // what this check meant before conditional voicemails existed. The drop route
  // still refuses safely if no rule matches for the specific contact.
  //
  // This read is wrapped rather than left to throw: it's the only reason this
  // page touches campaign_voicemails, and if it deploys before `npm run
  // migrate` has run, an unmigrated database would otherwise take the entire
  // dialer down for every volunteer with a bare Postgres error. A volunteer
  // who can't see a voicemail button can still make calls, so falling back to
  // "no voicemail" -- a state the UI already renders as a disabled button --
  // is strictly better than failing the page.
  let voicemailAvailable = false;
  try {
    const [voicemailRows, presentObjects] = await Promise.all([
      new SupabaseCampaignVoicemailRepository().listByCampaign(session.campaignId),
      listExistingVoicemailObjects(session.campaignId),
    ]);
    voicemailAvailable = voicemailRows.some((row) => presentObjects.has(row.objectPath));
  } catch {
    // Swallowed deliberately -- see comment above. The drop route makes its
    // own read and refuses safely, so this never lets a volunteer send a
    // voicemail that can't actually be delivered.
  }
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
      dictionary={dictionary}
    />
  );
}
