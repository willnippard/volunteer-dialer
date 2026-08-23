import { redirect } from "next/navigation";
import { Dialer } from "@/components/dialer";
import { getSession } from "@/lib/auth/session";
import { getCampaignOrThrow } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { hasCampaignVoicemail } from "@/lib/campaigns/voicemail";
import { hasPublicSupabaseConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function DialerPage() {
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
  if (session.role !== "volunteer" || !session.campaignId) redirect("/admin");

  const campaign = await getCampaignOrThrow(session.campaignId, new SupabaseCampaignRepository());
  const voicemailAvailable = await hasCampaignVoicemail(session.campaignId);

  return <Dialer callScript={campaign.callScript} voicemailAvailable={voicemailAvailable} />;
}
