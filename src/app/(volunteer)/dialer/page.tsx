import Link from "next/link";
import { redirect } from "next/navigation";
import { Dialer } from "@/components/dialer";
import { getSession } from "@/lib/auth/session";
import { CampaignServiceError, getCampaignOrThrow } from "@/lib/campaigns/service";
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

  // The session outlives the campaign row, so a campaign deleted mid-session
  // leaves a volunteer holding a cookie that points at nothing. Show them a
  // panel explaining that rather than a raw Next.js error page.
  let campaign;
  try {
    campaign = await getCampaignOrThrow(session.campaignId, new SupabaseCampaignRepository());
  } catch (error) {
    if (error instanceof CampaignServiceError) {
      return (
        <main className="centered-page">
          <section className="notice-panel">
            <p className="eyebrow">Call desk</p>
            <h1>Not authorized.</h1>
            <p>{error.message} Ask an organizer for the current campaign password, then sign in again.</p>
            <p>
              <Link className="back-link" href="/">Back to sign in</Link>
            </p>
          </section>
        </main>
      );
    }
    throw error;
  }

  const voicemailAvailable = await hasCampaignVoicemail(session.campaignId);
  const today = new Date().toLocaleDateString("en-US", {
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
    />
  );
}
