import Link from "next/link";
import { redirect } from "next/navigation";
import { CampaignActiveForm } from "@/components/campaign-active-form";
import { CampaignCallOrderForm } from "@/components/campaign-call-order-form";
import { CampaignCallbacksForm } from "@/components/campaign-callbacks-form";
import { CampaignNameForm } from "@/components/campaign-name-form";
import { CampaignPasswordForm } from "@/components/campaign-password-form";
import { CampaignRosterPanel } from "@/components/campaign-roster-panel";
import { CampaignScriptForm } from "@/components/campaign-script-form";
import { CampaignVoicemailList } from "@/components/campaign-voicemail-list";
import { hasPermission } from "@/lib/auth/actor";
import { loadStaffPage } from "@/lib/auth/staff-page";
import { CampaignServiceError, getManagedCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { listExistingVoicemailObjects } from "@/lib/campaigns/voicemail";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import type { VoicemailMatchField } from "@/lib/campaigns/voicemail-rules";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { getContactStats } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { SupabaseVolunteerRepository } from "@/lib/volunteers/supabase-repository";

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

  const state = await loadStaffPage();
  if (state.kind === "signed-out" || state.kind === "not-staff") redirect("/admin");
  if (state.kind === "not-authorized") return notAuthorized(state.message);
  const { actor } = state;
  if (actor.mustChangePassword) redirect("/admin");

  const { id } = await params;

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

  const volunteers = new SupabaseVolunteerRepository();
  // The API enforces both; the page only decides what to offer.
  const canEditSettings = hasPermission(actor, "phonebank_settings");
  const canLaunch = hasPermission(actor, "phonebank_launch");

  const voicemails = new SupabaseCampaignVoicemailRepository();
  // Only the voicemail settings need these, so skip them for view-only staff.
  const fieldValuesFor = (field: VoicemailMatchField) =>
    canEditSettings ? voicemails.listFieldValues(id, field) : Promise.resolve([]);
  const [
    stats,
    recordings,
    existingRecordings,
    memberStatuses,
    languages,
    tags,
    roster,
    organizationVolunteers,
  ] = await Promise.all([
    getContactStats(id, new SupabaseContactRepository()),
    voicemails.listByCampaign(id),
    listExistingVoicemailObjects(id),
    fieldValuesFor("member_status"),
    fieldValuesFor("preferred_language"),
    fieldValuesFor("tags"),
    volunteers.listRoster(campaign.id),
    volunteers.listByOrg(campaign.orgId),
  ]);
  const voicemailAvailable = recordings.some((recording) => existingRecordings.has(recording.objectPath));

  return (
    <main className="admin-shell">
      <div className="admin-header">
        <div>
          <p className="eyebrow">Campaign</p>
          <h1 className="admin-title">{campaign.name}</h1>
        </div>
        <Link className="back-link" href="/admin">Back to campaigns</Link>
      </div>

      {/* Both flags are fixed when the campaign is created and have no
          toggles, so this is a read-only explanation rather than a control.
          Without it a repeating campaign's Contacts card looks broken:
          nothing is ever claimed, so "Remaining in pool" never falls even
          after a hundred calls. */}
      {campaign.repeatContacts || !campaign.syncToQomon || campaign.simulateCalls ? (
        <p className="admin-demo-note">
          {campaign.simulateCalls ? <span className="tag-pill">Simulated calls</span> : null}
          {campaign.simulateCalls ? "Calls here ring and connect on screen only; nobody is dialed. " : null}
          {campaign.repeatContacts ? <span className="tag-pill">Repeats</span> : null}
          {campaign.syncToQomon ? null : <span className="tag-pill">No Qomon sync</span>}
          {campaign.repeatContacts
            ? "Contacts here are never marked as contacted, so the same people can be called over and over, and the call-order settings below have no effect. "
            : null}
          {campaign.syncToQomon
            ? "Interactions logged here do reach Qomon, so this campaign exercises the real sync."
            : "Nothing logged here is ever synced to Qomon."}
        </p>
      ) : null}

      {canEditSettings ? null : (
        <p className="admin-demo-note">
          You can view this campaign. Changing its settings needs the phone bank settings permission,
          which an org admin can give you.
        </p>
      )}

      {/* How it's going first, then what gets changed most while a campaign
          runs. Settings made once at the start come last. */}
      <div className="admin-grid admin-grid--sections">
        <section className="admin-card">
          <h2>Status</h2>
          {canLaunch ? (
            <CampaignActiveForm campaignId={campaign.id} isActive={campaign.isActive} />
          ) : (
            <p>
              {campaign.isActive ? "Open." : "Closed."} Opening or closing it needs the phone bank launch
              permission.
            </p>
          )}
        </section>

        <section className="admin-card">
          <h2>Contacts</h2>
          <dl className="admin-stats">
            <div>
              <dt>Total contacts</dt>
              <dd>{stats.total}</dd>
            </div>
            <div>
              <dt>Called</dt>
              <dd>{stats.called}</dd>
            </div>
            <div>
              <dt>Remaining in pool</dt>
              <dd>{stats.total - stats.claimed}</dd>
            </div>
          </dl>
          <p>
            &ldquo;Called&rdquo; counts every contact a volunteer logged an outcome for, including no
            answer and voicemail. Import more with{" "}
            <code>
              npm run import-contacts -- {state.organization.slug} {campaign.slug} file.csv
            </code>
            .
          </p>
        </section>

        {canEditSettings ? (
          <section className="admin-card admin-card--wide">
            <h2>Call script</h2>
            <CampaignScriptForm campaignId={campaign.id} callScript={campaign.callScript} />
          </section>
        ) : null}

        <div className="admin-stack">
          {canEditSettings ? (
            <section className="admin-card">
              <h2>Voicemail</h2>
              <CampaignVoicemailList
                campaignId={campaign.id}
                voicemails={recordings.map((recording) => ({
                  id: recording.id,
                  label: recording.label,
                  position: recording.position,
                  matchField: recording.matchField,
                  matchOperator: recording.matchOperator,
                  matchValues: recording.matchValues,
                  hasAudio: existingRecordings.has(recording.objectPath),
                }))}
                fieldValues={{ member_status: memberStatuses, preferred_language: languages, tags }}
              />
            </section>
          ) : (
            <section className="admin-card">
              <h2>Settings</h2>
              <dl className="admin-stats">
                <div>
                  <dt>Call order</dt>
                  <dd>
                    {[
                      campaign.prioritizeDonors ? "Donors first" : null,
                      campaign.deprioritizeMembers ? "Members last" : null,
                    ]
                      .filter(Boolean)
                      .join(", ") || "Random"}
                  </dd>
                </div>
                <div>
                  <dt>Callbacks</dt>
                  <dd>{campaign.callbacksEnabled ? "Asked" : "Not asked"}</dd>
                </div>
                <div>
                  <dt>Voicemail</dt>
                  <dd>{voicemailAvailable ? "Uploaded" : "None"}</dd>
                </div>
              </dl>
            </section>
          )}
        </div>

        <div className="admin-stack">
          <section className="admin-card">
            <h2>Volunteers</h2>
            <CampaignRosterPanel
              campaignId={campaign.id}
              requireRoster={campaign.requireRoster}
              roster={roster.map((volunteer) => ({ volunteerId: volunteer.id, displayName: volunteer.displayName }))}
              organizationVolunteers={organizationVolunteers.map((volunteer) => ({
                volunteerId: volunteer.id,
                displayName: volunteer.displayName,
              }))}
            />
            {canEditSettings ? <CampaignPasswordForm campaignId={campaign.id} /> : null}
          </section>

          {canEditSettings ? (
            <>
              <section className="admin-card">
                <h2>Call settings</h2>
                <p className="eyebrow">Call order</p>
                <CampaignCallOrderForm
                  campaignId={campaign.id}
                  prioritizeDonors={campaign.prioritizeDonors}
                  deprioritizeMembers={campaign.deprioritizeMembers}
                />
                <p className="eyebrow">Feedback form</p>
                <CampaignCallbacksForm campaignId={campaign.id} callbacksEnabled={campaign.callbacksEnabled} />
              </section>

              <section className="admin-card">
                <h2>Campaign name</h2>
                <CampaignNameForm campaignId={campaign.id} name={campaign.name} />
              </section>
            </>
          ) : null}
        </div>
      </div>
    </main>
  );
}
