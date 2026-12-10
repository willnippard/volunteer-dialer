import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { hashPassword } from "../src/lib/auth/password";
import { findCampaignIdForVolunteerPassword } from "../src/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "../src/phonebank/lib/campaigns/supabase-repository";
import {
  DEMO_CAMPAIGNS,
  DEMO_ORG,
  DEMO_ORGANIZER_NAME,
  DEMO_ROSTER,
  DEMO_SUPPORT_LEVELS,
  DEMO_TWILIO,
  demoCallHistory,
  demoContacts,
  demoVolunteers,
} from "./lib/demo-organization-plan";
import { loadScriptEnv, namedArgs } from "./lib/script-env";

// Builds a fictional organization to show the app off with no risk: its
// campaigns simulate calls (nothing reaches Twilio), it has no Qomon key
// (nothing syncs), and every contact's number is in the range reserved for
// fiction. Everything it writes belongs to the organization with slug "demo"
// and nothing else is touched. --reset wipes that organization's content and
// builds it again, for a clean demo.

const USAGE = `Usage: npm run seed-demo-organization -- [--prod] \\
  --password <phone bank password> \\
  --roster-password <roster campaign password> \\
  [--organizer-password <password for "${DEMO_ORGANIZER_NAME}">] \\
  [--reset]

Campaign passwords must be at least 8 characters and unique across every
active campaign, since volunteers sign in by password alone.`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function must<T>(label: string, query: PromiseLike<{ data: T; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await query;
  if (error) fail(`${label}: ${error.message}`);
  return data;
}

async function wipe(db: SupabaseClient, orgId: string) {
  const campaigns = await must(
    "Reading demo campaigns",
    db.from("campaigns").select("id").eq("org_id", orgId),
  );
  const campaignIds = (campaigns ?? []).map((row: { id: string }) => row.id);
  if (campaignIds.length > 0) {
    await must("Clearing demo interactions", db.from("contact_interactions").delete().in("campaign_id", campaignIds));
    await must("Clearing demo calls", db.from("call_audit").delete().in("campaign_id", campaignIds));
    await must("Clearing demo lists", db.from("campaign_contacts").delete().in("campaign_id", campaignIds));
    await must("Clearing demo contacts", db.from("contacts").delete().eq("org_id", orgId));
    await must("Clearing demo campaigns", db.from("campaigns").delete().in("id", campaignIds));
  }
  // Aliases point at other volunteers, so unlink them before deleting.
  await must("Unlinking demo aliases", db.from("volunteers").update({ merged_into_id: null }).eq("org_id", orgId));
  await must("Clearing demo volunteers", db.from("volunteers").delete().eq("org_id", orgId));
  await must("Clearing demo support levels", db.from("qomon_support_levels").delete().eq("org_id", orgId));
  await must("Clearing demo memberships", db.from("org_memberships").delete().eq("org_id", orgId));
}

async function main() {
  let args: Record<string, string>;
  try {
    args = namedArgs(process.argv.slice(2), ["password", "roster-password", "organizer-password"], ["reset"]);
  } catch (error) {
    fail(`${error instanceof Error ? error.message : error}\n\n${USAGE}`);
  }
  const reset = process.argv.includes("--reset");
  const passwords = { open: args.password, roster: args["roster-password"] };
  if (!passwords.open || !passwords.roster) fail(USAGE);
  if (passwords.open === passwords.roster) fail("The two campaign passwords must differ.");
  for (const password of [passwords.open, passwords.roster, args["organizer-password"]]) {
    if (password !== undefined && password.length < 8) fail("Every password must be at least 8 characters.");
  }

  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();
  const db = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } });

  // The organization.
  const existing = await must(
    "Looking up the demo organization",
    db.from("organizations").select("id, is_default").eq("slug", DEMO_ORG.slug).maybeSingle(),
  );
  let orgId: string;
  if (existing) {
    if ((existing as { is_default: boolean }).is_default) fail(`"${DEMO_ORG.slug}" is the default organization; refusing to touch it.`);
    if (!reset) fail(`The demo organization already exists. Add --reset to wipe and rebuild it.`);
    orgId = (existing as { id: string }).id;
    await wipe(db, orgId);
    console.log("Wiped the demo organization's content.");
  } else {
    const created = await must(
      "Creating the demo organization",
      db.from("organizations").insert({ name: DEMO_ORG.name, slug: DEMO_ORG.slug }).select("id").single(),
    );
    orgId = (created as { id: string }).id;
    console.log(`Created "${DEMO_ORG.name}".`);
  }
  // Placeholder Twilio values only; no secrets, and no Qomon key at all.
  await must("Setting placeholder integrations", db.from("organizations").update({ ...DEMO_TWILIO, name: DEMO_ORG.name }).eq("id", orgId));

  // Passwords are checked against every other active campaign, after the
  // wipe so a rebuild can reuse its own.
  const campaignRepository = new SupabaseCampaignRepository();
  for (const [key, password] of Object.entries(passwords)) {
    if (await findCampaignIdForVolunteerPassword(password, campaignRepository)) {
      fail(`The ${key === "open" ? "--password" : "--roster-password"} is already used by another campaign. Pick another.`);
    }
  }

  // Campaigns.
  const campaignIds: Record<string, string> = {};
  for (const campaign of DEMO_CAMPAIGNS) {
    const row = await must(
      `Creating ${campaign.name}`,
      db
        .from("campaigns")
        .insert({
          org_id: orgId,
          name: campaign.name,
          slug: campaign.slug,
          volunteer_password_hash: await hashPassword(passwords[campaign.key]),
          call_script: campaign.callScript,
          repeat_contacts: campaign.repeatContacts,
          require_roster: campaign.requireRoster,
          callbacks_enabled: campaign.callbacksEnabled,
          sync_to_qomon: false,
          simulate_calls: true,
        })
        .select("id")
        .single(),
    );
    campaignIds[campaign.key] = (row as { id: string }).id;
  }

  // Support levels, so the feedback form offers them.
  await must(
    "Adding support levels",
    db.from("qomon_support_levels").insert(DEMO_SUPPORT_LEVELS.map((level) => ({ ...level, org_id: orgId, is_active: true }))),
  );

  // Contacts.
  const contacts = demoContacts();
  const contactInserts = contacts.map(({ campaignKey, ...contact }) => ({
    campaignId: campaignIds[campaignKey],
    row: { ...contact, org_id: orgId },
  }));
  const contactRows = await must(
    "Adding contacts",
    db
      .from("contacts")
      .insert(contactInserts.map(({ row }) => row))
      .select("id, qomon_id"),
  );
  const contactIdByQomon = new Map((contactRows as Array<{ id: string; qomon_id: number }>).map((row) => [row.qomon_id, row.id]));
  await must(
    "Adding contacts to campaigns",
    db.from("campaign_contacts").insert(
      contactInserts.map(({ campaignId, row }) => ({
        org_id: orgId,
        campaign_id: campaignId,
        contact_id: contactIdByQomon.get(row.qomon_id),
      })),
    ),
  );

  // Volunteers and rosters.
  const history = demoCallHistory(contacts);
  const now = Date.now();
  const lastSeen = new Map<string, number>();
  for (const call of history) lastSeen.set(call.volunteerName, Math.min(lastSeen.get(call.volunteerName) ?? Infinity, call.minutesAgo));
  const volunteerRows = await must(
    "Adding volunteers",
    db
      .from("volunteers")
      .insert(
        demoVolunteers().map((volunteer) => ({
          org_id: orgId,
          display_name: volunteer.displayName,
          name_key: volunteer.nameKey,
          last_seen_at: lastSeen.has(volunteer.displayName)
            ? new Date(now - lastSeen.get(volunteer.displayName)! * 60_000).toISOString()
            : null,
        })),
      )
      .select("id, display_name"),
  );
  const volunteerId = new Map((volunteerRows as Array<{ id: string; display_name: string }>).map((row) => [row.display_name, row.id]));

  const roster = new Set<string>();
  for (const call of history) roster.add(`${call.campaignKey}|${call.volunteerName}`);
  for (const name of DEMO_ROSTER) roster.add(`roster|${name}`);
  await must(
    "Adding rosters",
    db.from("campaign_volunteers").insert(
      [...roster].map((entry) => {
        const [key, name] = entry.split("|");
        return { campaign_id: campaignIds[key], volunteer_id: volunteerId.get(name) };
      }),
    ),
  );

  // Call history: a finished call and its feedback for each.
  const calledRoster = new Set<string>();
  for (const call of history) {
    const contact = contacts[call.contactIndex];
    const contactId = contactIdByQomon.get(contact.qomon_id)!;
    const startedAt = new Date(now - call.minutesAgo * 60_000);
    const answered = call.outcome === "reached" || call.outcome === "voicemail";
    const endedAt = new Date(startedAt.getTime() + (call.durationSeconds + 20) * 1000);
    const conferenceId = randomUUID().replace(/-/g, "");
    const audit = await must(
      "Adding a past call",
      db
        .from("call_audit")
        .insert({
          user_id: randomUUID(),
          volunteer_name: call.volunteerName,
          volunteer_id: volunteerId.get(call.volunteerName),
          contact_id: contactId,
          campaign_id: campaignIds[call.campaignKey],
          destination_e164: contact.phone_e164,
          conference_name: `call_${conferenceId}`,
          idempotency_key: randomUUID(),
          status: call.outcome === "no_answer" ? "no_answer" : "completed",
          voicemail_state: call.outcome === "voicemail" ? "completed" : "not_requested",
          recipient_call_sid: `CA${conferenceId}`,
          connected_duration_seconds: answered ? call.durationSeconds : null,
          created_at: startedAt.toISOString(),
          answered_at: answered ? new Date(startedAt.getTime() + 8000).toISOString() : null,
          ended_at: endedAt.toISOString(),
          updated_at: endedAt.toISOString(),
        })
        .select("id")
        .single(),
    );
    await must(
      "Adding feedback",
      db.from("contact_interactions").insert({
        contact_id: contactId,
        campaign_id: campaignIds[call.campaignKey],
        call_id: (audit as { id: string }).id,
        volunteer_name: call.volunteerName,
        volunteer_id: volunteerId.get(call.volunteerName),
        outcome: call.outcome,
        notes: call.notes,
        support_level: call.supportLevel,
        callback_requested: call.callbackRequested,
        created_at: endedAt.toISOString(),
      }),
    );
    if (call.campaignKey === "roster") calledRoster.add(contactId);
  }
  // The roster campaign hands each contact out once, so the ones already
  // called are no longer in its queue.
  if (calledRoster.size > 0) {
    await must(
      "Marking called contacts",
      db
        .from("campaign_contacts")
        .update({ contacted: true, contacted_at: new Date(now).toISOString() })
        .eq("campaign_id", campaignIds.roster)
        .in("contact_id", [...calledRoster]),
    );
  }

  // An organizer who can edit phone bank settings but not open or close
  // campaigns, to show what permissions do.
  if (args["organizer-password"]) {
    const staff = await must(
      "Adding the demo organizer",
      db
        .from("admins")
        .upsert(
          { name: DEMO_ORGANIZER_NAME, password_hash: await hashPassword(args["organizer-password"]), must_change_password: false },
          { onConflict: "name_normalized" },
        )
        .select("id")
        .single(),
    );
    await must(
      "Giving the demo organizer a membership",
      db.from("org_memberships").upsert(
        { staff_id: (staff as { id: string }).id, org_id: orgId, role: "organizer", phonebank_settings: true },
        { onConflict: "staff_id,org_id" },
      ),
    );
  }

  console.log(`
"${DEMO_ORG.name}" is ready:
  ${DEMO_CAMPAIGNS.map((c) => `${c.name} (${c.requireRoster ? "roster only" : "open"}${c.repeatContacts ? ", never runs out" : ""})`).join("\n  ")}
  ${contacts.length} fictional contacts, ${demoVolunteers().length} volunteers, ${history.length} past calls
  Calls are simulated and nothing syncs to Qomon.

Volunteers sign in with any name and a campaign password. Roster campaign names: ${DEMO_ROSTER.join(", ")}.
${args["organizer-password"] ? `"${DEMO_ORGANIZER_NAME}" signs in with the organizer password.\n` : ""}As super admin, switch into it from /platform.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
