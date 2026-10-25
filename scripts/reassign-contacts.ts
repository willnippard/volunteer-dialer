import { readFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { readContactsCsv } from "./lib/contacts-import";
import { planReassignment, type ContactOwnership } from "./lib/reassign-plan";
import { loadScriptEnv, namedArgs } from "./lib/script-env";

const VALUE_FLAGS = ["csv", "to"] as const;
const CONFIRM_FLAG = "confirm";

// Supabase caps how many values fit in a single .in() filter comfortably;
// the contact lists here run to a few thousand rows.
const CHUNK = 400;

const USAGE = `Usage: npm run reassign-contacts -- [--prod] \\
  --csv campaign-inbox/<folder>/contacts.csv \\
  --to <campaign-slug> \\
  [--confirm]

Without --confirm it prints what would move and changes nothing.`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += CHUNK) out.push(items.slice(i, i + CHUNK));
  return out;
}

async function loadOwnership(
  admin: SupabaseClient,
  qomonIds: number[],
): Promise<ContactOwnership[]> {
  const owned: ContactOwnership[] = [];
  for (const batch of chunks(qomonIds)) {
    const { data, error } = await admin
      .from("contacts")
      .select("qomon_id, campaign_id, contacted")
      .in("qomon_id", batch);
    if (error) fail(`Failed to look up contacts: ${error.message}`);
    for (const row of data || []) {
      owned.push({ qomonId: row.qomon_id, campaignId: row.campaign_id, contacted: row.contacted });
    }
  }
  return owned;
}

async function main() {
  const argv = process.argv.slice(2);

  let args: Record<string, string>;
  try {
    args = namedArgs(argv, VALUE_FLAGS, [CONFIRM_FLAG]);
  } catch (error) {
    fail(`${error instanceof Error ? error.message : error}\n\n${USAGE}`);
  }
  const missingFlags = VALUE_FLAGS.filter((flag) => !args[flag]);
  if (missingFlags.length > 0) {
    fail(`Missing required option${missingFlags.length > 1 ? "s" : ""} ${missingFlags.map((f) => `--${f}`).join(", ")}.\n\n${USAGE}`);
  }
  const confirmed = argv.includes(`--${CONFIRM_FLAG}`);

  let csvText: string;
  try {
    csvText = readFileSync(args.csv, "utf-8");
  } catch {
    fail(`Could not read the contact list at ${args.csv}.`);
  }
  const qomonIds = readContactsCsv(csvText).flatMap((row) =>
    "record" in row ? [row.record.qomon_id] : [],
  );
  if (qomonIds.length === 0) {
    fail(`No usable contacts in ${args.csv}.`);
  }

  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: campaigns, error: campaignsError } = await admin.from("campaigns").select("id, slug");
  if (campaignsError) fail(`Failed to load campaigns: ${campaignsError.message}`);
  const slugById = new Map((campaigns || []).map((row) => [row.id, row.slug]));
  const target = (campaigns || []).find((row) => row.slug === args.to);
  if (!target) fail(`No campaign found with slug "${args.to}".`);

  const plan = planReassignment(qomonIds, await loadOwnership(admin, qomonIds), target.id);

  console.log(`\n${qomonIds.length} contact(s) in ${args.csv}:`);
  for (const source of plan.sources) {
    console.log(
      `  ${String(source.total).padStart(6)} would move out of "${slugById.get(source.campaignId) || source.campaignId}"` +
        (source.contacted > 0 ? ` (${source.contacted} already called)` : ""),
    );
  }
  if (plan.alreadyInTarget.length > 0) {
    console.log(`  ${String(plan.alreadyInTarget.length).padStart(6)} already in "${target.slug}" — unchanged`);
  }
  if (plan.missing.length > 0) {
    console.log(
      `  ${String(plan.missing.length).padStart(6)} not in the database at all — add them with npm run import-contacts`,
    );
  }

  if (plan.move.length === 0) {
    console.log(`\nNothing to move.`);
    return;
  }
  if (plan.contactedMoving > 0) {
    console.log(
      `\n${plan.contactedMoving} of the contacts moving have already been called. They keep that status, so "${target.slug}" will never queue them; their existing call history stays with the campaign the call happened under.`,
    );
  }

  if (!confirmed) {
    console.log(`\nNothing was changed. Re-run the same command with --confirm to move ${plan.move.length} contact(s) into "${target.slug}".`);
    return;
  }

  let moved = 0;
  for (const batch of chunks(plan.move)) {
    const { error, count } = await admin
      .from("contacts")
      .update({ campaign_id: target.id }, { count: "exact" })
      .in("qomon_id", batch);
    if (error) {
      fail(`Moved ${moved} contact(s), then failed: ${error.message}\nRe-run with --confirm to continue from where it stopped.`);
    }
    moved += count ?? 0;
  }

  console.log(`\nMoved ${moved} contact(s) into "${target.slug}".`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
