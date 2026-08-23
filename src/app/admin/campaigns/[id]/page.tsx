import Link from "next/link";
import { redirect } from "next/navigation";
import { CampaignNameForm } from "@/components/campaign-name-form";
import { CampaignOwnersForm } from "@/components/campaign-owners-form";
import { CampaignPasswordForm } from "@/components/campaign-password-form";
import { CampaignScriptForm } from "@/components/campaign-script-form";
import { CampaignVoicemailForm } from "@/components/campaign-voicemail-form";
import { listAdmins, resolveAdminActor } from "@/lib/auth/admins";
import { getSession } from "@/lib/auth/session";
import { CampaignServiceError, getManagedCampaign, listCampaignOwners } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { hasCampaignVoicemail } from "@/lib/campaigns/voicemail";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { getContactStats } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";

export const dynamic = "force-dynamic";

export default async function CampaignSettingsPage({ params }: { params: Promise<{ id: string }> }) {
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
  if (!session) redirect("/admin");
  if (session.role !== "admin") redirect("/admin");

  const { id } = await params;
  const actor = await resolveAdminActor(session);
  const repository = new SupabaseCampaignRepository();

  let campaign;
  try {
    campaign = await getManagedCampaign(id, actor, repository);
  } catch (error) {
    if (error instanceof CampaignServiceError) {
      return (
        <main className="centered-page">
          <section className="notice-panel">
            <p className="eyebrow">Admin</p>
            <h1>Not authorized.</h1>
            <p>{error.message}</p>
            <p>
              <Link href="/admin">Back to campaigns</Link>
            </p>
          </section>
        </main>
      );
    }
    throw error;
  }

  const [owners, stats, voicemailAvailable, allAdmins] = await Promise.all([
    listCampaignOwners(id, actor, repository),
    getContactStats(id, new SupabaseContactRepository()),
    hasCampaignVoicemail(id),
    actor.isSuperAdmin ? listAdmins() : Promise.resolve([]),
  ]);

  return (
    <main className="centered-page">
      <section className="notice-panel">
        <p className="eyebrow">Campaign</p>
        <CampaignNameForm campaignId={campaign.id} name={campaign.name} />

        <p className="eyebrow">Volunteer password</p>
        <CampaignPasswordForm campaignId={campaign.id} />

        <p className="eyebrow">Call script</p>
        <CampaignScriptForm campaignId={campaign.id} callScript={campaign.callScript} />

        <p className="eyebrow">Voicemail</p>
        <CampaignVoicemailForm campaignId={campaign.id} hasVoicemail={voicemailAvailable} />

        <p className="eyebrow">Contact list</p>
        <p>
          {stats.contacted} of {stats.total} contacted ({stats.total - stats.contacted} remaining). Import
          more with <code>npm run import-contacts -- {campaign.slug} file.csv</code>.
        </p>

        <p className="eyebrow">Owners</p>
        <ul className="campaign-list">
          {owners.map((owner) => (
            <li key={owner.adminId}>{owner.name}</li>
          ))}
        </ul>
        {actor.isSuperAdmin ? (
          <CampaignOwnersForm campaignId={campaign.id} owners={owners} admins={allAdmins} />
        ) : null}

        <p>
          <Link href="/admin">Back to campaigns</Link>
        </p>
      </section>
    </main>
  );
}
