import Link from "next/link";
import { redirect } from "next/navigation";
import { CampaignNameForm } from "@/components/campaign-name-form";
import { CampaignOwnersForm } from "@/components/campaign-owners-form";
import { CampaignPasswordForm } from "@/components/campaign-password-form";
import { CampaignScriptForm } from "@/components/campaign-script-form";
import { CampaignVoicemailList } from "@/components/campaign-voicemail-list";
import { listAdmins, resolveAdminActor } from "@/lib/auth/admins";
import { AuthorizationError, getSession } from "@/lib/auth/session";
import { CampaignServiceError, getManagedCampaign, listCampaignOwners } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { listExistingVoicemailObjects } from "@/lib/campaigns/voicemail";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { getContactStats } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";

export const dynamic = "force-dynamic";

// Same shape used by src/lib/contacts/service.ts and src/lib/calls/service.ts.
// The id here comes straight off the URL, so it has to be checked before it
// reaches a `.eq("id", ...)` query -- Postgres rejects a non-UUID with a raw
// "invalid input syntax for type uuid" error, which would surface as a 500
// rather than the not-authorized panel below.
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function notAuthorized(message: string) {
  return (
    <main className="centered-page">
      <section className="notice-panel">
        <p className="eyebrow">Admin</p>
        <h1>Not authorized.</h1>
        <p>{message}</p>
        <p>
          <Link className="back-link" href="/admin">Back to campaigns</Link>
        </p>
      </section>
    </main>
  );
}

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

  let actor;
  try {
    actor = await resolveAdminActor(session);
  } catch (error) {
    if (error instanceof AuthorizationError) return notAuthorized(error.message);
    throw error;
  }

  // A non-UUID path segment can't match any campaign, so treat it exactly
  // like one this admin can't reach rather than letting it hit the database.
  if (!UUID_PATTERN.test(id)) return notAuthorized("That campaign could not be found.");

  const repository = new SupabaseCampaignRepository();

  let campaign;
  try {
    campaign = await getManagedCampaign(id, actor, repository);
  } catch (error) {
    if (error instanceof CampaignServiceError) return notAuthorized(error.message);
    throw error;
  }

  const voicemailRepository = new SupabaseCampaignVoicemailRepository();
  const [owners, stats, allAdmins, voicemailRows, presentObjects, memberStatusValues, languageValues, tagValues] =
    await Promise.all([
      listCampaignOwners(id, actor, repository),
      getContactStats(id, new SupabaseContactRepository()),
      actor.isSuperAdmin ? listAdmins() : Promise.resolve([]),
      voicemailRepository.listByCampaign(id),
      listExistingVoicemailObjects(id),
      voicemailRepository.listFieldValues(id, "member_status"),
      voicemailRepository.listFieldValues(id, "preferred_language"),
      voicemailRepository.listFieldValues(id, "tags"),
    ]);

  return (
    <main className="admin-shell">
      <div className="admin-header">
        <div>
          <p className="eyebrow">Campaign</p>
          <h1 className="admin-title">{campaign.name}</h1>
        </div>
        <Link className="back-link" href="/admin">Back to campaigns</Link>
      </div>

      <div className="admin-grid admin-grid--sections">
        <section className="admin-card">
          <h2>Details</h2>
          <p className="eyebrow">Name</p>
          <CampaignNameForm campaignId={campaign.id} name={campaign.name} />
          <p className="eyebrow">Volunteer password</p>
          <CampaignPasswordForm campaignId={campaign.id} />
        </section>

        <section className="admin-card">
          <h2>Call script</h2>
          <CampaignScriptForm campaignId={campaign.id} callScript={campaign.callScript} />
        </section>

        <section className="admin-card">
          <h2>Voicemail</h2>
          <CampaignVoicemailList
            campaignId={campaign.id}
            voicemails={voicemailRows.map((row) => ({
              id: row.id,
              label: row.label,
              position: row.position,
              matchField: row.matchField,
              matchOperator: row.matchOperator,
              matchValues: row.matchValues,
              hasAudio: presentObjects.has(row.objectPath),
            }))}
            fieldValues={{
              member_status: memberStatusValues,
              preferred_language: languageValues,
              tags: tagValues,
            }}
          />
        </section>

        <section className="admin-card">
          <h2>Contacts</h2>
          <p>
            {stats.contacted} of {stats.total} contacted ({stats.total - stats.contacted} remaining). Import
            more with <code>npm run import-contacts -- {campaign.slug} file.csv</code>.
          </p>
        </section>

        <section className="admin-card">
          <h2>Owners</h2>
          <ul className="campaign-list">
            {owners.map((owner) => (
              <li key={owner.adminId}>{owner.name}</li>
            ))}
          </ul>
          {actor.isSuperAdmin ? (
            <CampaignOwnersForm campaignId={campaign.id} owners={owners} admins={allAdmins} />
          ) : null}
        </section>
      </div>
    </main>
  );
}
