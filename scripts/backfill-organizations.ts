import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { slugify } from "../src/lib/campaigns/domain";
import { nameKey } from "../src/lib/volunteers/name";
import {
  planMemberships,
  planVolunteers,
  type NameSighting,
} from "./lib/organizations-backfill-plan";
import { loadScriptEnv, scriptArgs } from "./lib/script-env";

// Moves the pre-organizations data into a default organization. Runs between
// the organizations migration (part A) and the release that depends on it, and
// again after that release is live to pick up anything the previous release
// wrote in between. Safe to rerun: it only fills in what is still missing and
// never overwrites memberships or volunteers that already exist.
//
// It deliberately doesn't copy the deployment's Qomon or Twilio credentials
// into the organization row: the default organization falls back to the env
// for anything left unset, and credentials are entered through /platform.

const PAGE_SIZE = 1000;
// `in` filters travel in the URL, so long id/name lists are split.
const IN_BATCH = 150;

type Db = SupabaseClient;

async function selectAll<T>(db: Db, table: string, columns: string): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db.from(table).select(columns).range(from, from + PAGE_SIZE - 1);
    if (error) throw new Error(`Reading ${table}: ${error.message}`);
    rows.push(...((data || []) as T[]));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

function chunks<T>(items: T[], size = IN_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

async function fillNullOrgId(db: Db, table: string, orgId: string, campaignIds?: string[]) {
  const batches = campaignIds ? chunks(campaignIds) : [null];
  for (const batch of batches) {
    let query = db.from(table).update({ org_id: orgId }).is("org_id", null);
    if (batch) query = query.in("campaign_id", batch);
    const { error } = await query;
    if (error) throw new Error(`Filling ${table}.org_id: ${error.message}`);
  }
}

// Rows where `column` is still null -- only counting rows whose
// `nonBlankColumn` has a value, when given, since a row with no volunteer name
// has nothing to link.
async function countNull(db: Db, table: string, column: string, nonBlankColumn?: string) {
  let query = db.from(table).select("*", { count: "exact", head: true }).is(column, null);
  if (nonBlankColumn) query = query.neq(nonBlankColumn, "");
  const { count, error } = await query;
  if (error) throw new Error(`Counting ${table}.${column}: ${error.message}`);
  return count ?? 0;
}

async function main() {
  const [orgNameArg] = scriptArgs();
  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();
  const db = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // 1. The default organization.
  const { data: existing, error: orgError } = await db
    .from("organizations")
    .select("id, name, slug")
    .eq("is_default", true)
    .maybeSingle();
  if (orgError) throw new Error(`Looking up the default organization: ${orgError.message}`);

  let org = existing as { id: string; name: string; slug: string } | null;
  if (!org) {
    const name = orgNameArg?.trim();
    if (!name) {
      console.error('Usage: npm run backfill-organizations -- [--prod] "Organization Name"');
      process.exit(1);
    }
    const { data, error } = await db
      .from("organizations")
      .insert({ name, slug: slugify(name) || "organization", is_default: true })
      .select("id, name, slug")
      .single();
    if (error || !data) throw new Error(`Creating the default organization: ${error?.message}`);
    org = data as { id: string; name: string; slug: string };
    console.log(`Created default organization "${org.name}" (${org.slug}).`);
  } else {
    if (orgNameArg && orgNameArg.trim() !== org.name) {
      console.log(`Default organization already exists as "${org.name}"; ignoring "${orgNameArg}".`);
    }
    console.log(`Using default organization "${org.name}" (${org.slug}).`);
  }

  // 2. Campaigns without an organization belong to the default one.
  await fillNullOrgId(db, "campaigns", org.id);
  const campaigns = await selectAll<{ id: string; org_id: string }>(db, "campaigns", "id, org_id");
  const orgOfCampaign = new Map(campaigns.map((campaign) => [campaign.id, campaign.org_id]));
  const orgIds = [...new Set(campaigns.map((campaign) => campaign.org_id))];
  console.log(`Campaigns: ${campaigns.length}, across ${orgIds.length} organization(s).`);

  // 3. Calls and interactions take their campaign's organization.
  for (const orgId of orgIds) {
    const ids = campaigns.filter((campaign) => campaign.org_id === orgId).map((campaign) => campaign.id);
    await fillNullOrgId(db, "call_audit", orgId, ids);
    await fillNullOrgId(db, "contact_interactions", orgId, ids);
  }

  // 4. Data that was global before organizations belongs to the default one.
  for (const table of ["qomon_support_levels", "qomon_interaction_tags", "event_contacts", "event_check_ins", "event_members"]) {
    await fillNullOrgId(db, table, org.id);
  }

  // 5. Staff memberships in the default organization.
  const staff = await selectAll<{ id: string; name: string; is_super_admin: boolean }>(
    db,
    "admins",
    "id, name, is_super_admin",
  );
  const owners = await selectAll<{ admin_id: string }>(db, "campaign_owners", "admin_id");
  const { memberships, unassigned } = planMemberships(
    staff.map((row) => ({ id: row.id, name: row.name, isSuperAdmin: row.is_super_admin })),
    owners.map((row) => row.admin_id),
  );
  if (memberships.length > 0) {
    const { error } = await db.from("org_memberships").upsert(
      memberships.map((membership) => ({
        staff_id: membership.staffId,
        org_id: org.id,
        role: membership.role,
        phonebank_settings: membership.phonebankSettings,
        phonebank_launch: membership.phonebankLaunch,
        texting_access: membership.role === "org_admin",
        texting_send: membership.role === "org_admin",
      })),
      { onConflict: "staff_id,org_id", ignoreDuplicates: true },
    );
    if (error) throw new Error(`Writing memberships: ${error.message}`);
  }
  console.log(
    `Memberships: ${memberships.filter((m) => m.role === "org_admin").length} org admin(s), ` +
      `${memberships.filter((m) => m.role === "organizer").length} organizer(s).`,
  );
  for (const member of unassigned) {
    console.log(`  ${member.name} owned no campaign and isn't a super admin, so has no membership yet.`);
  }

  // 6. Volunteers, from every name already typed into calls, interactions and claims.
  //
  // Rows are linked by id, not by matching their stored name: PostgREST trims
  // whitespace inside `in (...)` lists, so a name stored with a stray space
  // would never match its own value.
  interface NamedRow {
    id: string;
    campaign_id: string;
    name: string | null;
    seen_at: string | null;
    linked: string | null;
  }
  const sources = [
    { table: "call_audit", nameColumn: "volunteer_name", idColumn: "volunteer_id", timeColumn: "created_at" },
    { table: "contact_interactions", nameColumn: "volunteer_name", idColumn: "volunteer_id", timeColumn: "created_at" },
    { table: "contacts", nameColumn: "claimed_by", idColumn: "claimed_by_volunteer_id", timeColumn: "claimed_at" },
  ] as const;
  const rowsBySource = new Map<string, NamedRow[]>();
  for (const source of sources) {
    const rows = await selectAll<Record<string, string | null>>(
      db,
      source.table,
      `id, campaign_id, ${source.nameColumn}, ${source.timeColumn}, ${source.idColumn}`,
    );
    rowsBySource.set(
      source.table,
      rows.map((row) => ({
        id: row.id as string,
        campaign_id: row.campaign_id as string,
        name: row[source.nameColumn],
        seen_at: row[source.timeColumn],
        linked: row[source.idColumn],
      })),
    );
  }

  const sightingsByOrg = new Map<string, NameSighting[]>();
  for (const rows of rowsBySource.values()) {
    for (const row of rows) {
      const orgId = orgOfCampaign.get(row.campaign_id);
      if (!orgId || !row.name) continue;
      if (!sightingsByOrg.has(orgId)) sightingsByOrg.set(orgId, []);
      sightingsByOrg.get(orgId)!.push({ campaignId: row.campaign_id, rawName: row.name, seenAt: row.seen_at });
    }
  }

  let volunteerCount = 0;
  for (const [orgId, sightings] of sightingsByOrg) {
    const plans = planVolunteers(sightings);
    volunteerCount += plans.length;

    for (const batch of chunks(plans, 200)) {
      const { error } = await db.from("volunteers").upsert(
        batch.map((plan) => ({
          org_id: orgId,
          display_name: plan.displayName,
          name_key: plan.nameKey,
          last_seen_at: plan.lastSeenAt,
        })),
        { onConflict: "org_id,name_key", ignoreDuplicates: true },
      );
      if (error) throw new Error(`Creating volunteers: ${error.message}`);
    }

    const { data: volunteerRows, error: volunteerError } = await db
      .from("volunteers")
      .select("id, name_key, merged_into_id")
      .eq("org_id", orgId);
    if (volunteerError) throw new Error(`Reading volunteers: ${volunteerError.message}`);
    // An alias resolves to the volunteer it was merged into.
    const idByKey = new Map(
      (volunteerRows || []).map((row) => [row.name_key as string, (row.merged_into_id || row.id) as string]),
    );

    for (const source of sources) {
      const idsByVolunteer = new Map<string, string[]>();
      for (const row of rowsBySource.get(source.table)!) {
        if (row.linked || !row.name || orgOfCampaign.get(row.campaign_id) !== orgId) continue;
        const volunteerId = idByKey.get(nameKey(row.name));
        if (!volunteerId) continue;
        if (!idsByVolunteer.has(volunteerId)) idsByVolunteer.set(volunteerId, []);
        idsByVolunteer.get(volunteerId)!.push(row.id);
      }
      for (const [volunteerId, rowIds] of idsByVolunteer) {
        for (const batch of chunks(rowIds)) {
          const { error } = await db
            .from(source.table)
            .update({ [source.idColumn]: volunteerId })
            .is(source.idColumn, null)
            .in("id", batch);
          if (error) throw new Error(`Linking ${source.table} to volunteers: ${error.message}`);
        }
      }
    }

    for (const plan of plans) {
      const volunteerId = idByKey.get(plan.nameKey)!;
      const { error: rosterError } = await db.from("campaign_volunteers").upsert(
        plan.campaignIds.map((campaignId) => ({ campaign_id: campaignId, volunteer_id: volunteerId })),
        { onConflict: "campaign_id,volunteer_id", ignoreDuplicates: true },
      );
      if (rosterError) throw new Error(`Writing rosters: ${rosterError.message}`);
    }
  }
  console.log(`Volunteers: ${volunteerCount} distinct name(s) linked to their calls, interactions and claims.`);

  // 7. Verify nothing was left behind.
  const leftovers: Array<[string, number]> = [
    ["campaigns.org_id", await countNull(db, "campaigns", "org_id")],
    ["call_audit.org_id", await countNull(db, "call_audit", "org_id")],
    ["contact_interactions.org_id", await countNull(db, "contact_interactions", "org_id")],
    ["call_audit.volunteer_id", await countNull(db, "call_audit", "volunteer_id", "volunteer_name")],
    [
      "contact_interactions.volunteer_id",
      await countNull(db, "contact_interactions", "volunteer_id", "volunteer_name"),
    ],
    ["qomon_support_levels.org_id", await countNull(db, "qomon_support_levels", "org_id")],
    ["qomon_interaction_tags.org_id", await countNull(db, "qomon_interaction_tags", "org_id")],
    ["event_contacts.org_id", await countNull(db, "event_contacts", "org_id")],
    ["event_check_ins.org_id", await countNull(db, "event_check_ins", "org_id")],
    ["event_members.org_id", await countNull(db, "event_members", "org_id")],
  ];

  console.log("\nStill unfilled (all must be 0 before the follow-up migration):");
  for (const [label, count] of leftovers) console.log(`  ${count === 0 ? "ok" : "!!"} ${label}: ${count}`);
  if (leftovers.some(([, count]) => count > 0)) {
    console.error("\nSome rows are still unfilled. Rerun this script; if they persist, investigate before migrating.");
    process.exit(1);
  }
  console.log("\nDone.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
