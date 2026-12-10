import { readFileSync, statSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { CALL_SCRIPT } from "../src/phonebank/lib/call-script";
import type { StaffActor } from "../src/lib/auth/actor";
import { slugify } from "../src/lib/slug";
import { CampaignServiceError, createCampaign } from "../src/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "../src/phonebank/lib/campaigns/supabase-repository";
import { SupabaseCampaignVoicemailRepository } from "../src/phonebank/lib/campaigns/voicemail-repository";
import { createVoicemail } from "../src/phonebank/lib/campaigns/voicemail-service";
import { ALL_PERMISSIONS } from "../src/lib/organizations/domain";
import { importContactRows, readContactsCsv, type ContactRowResult } from "./lib/contacts-import";
import { loadScriptEnv, namedArgs } from "./lib/script-env";

const VALUE_FLAGS = ["org", "name", "password", "csv", "voicemail", "script"] as const;
const BOOLEAN_FLAGS = ["repeat-contacts", "no-qomon-sync"] as const;

const USAGE = `Usage: npm run new-campaign -- [--prod] \\
  --org <org-slug> \\
  --name "Campaign Name" \\
  --password <volunteer-password> \\
  --csv campaign-inbox/<folder>/contacts.csv \\
  --voicemail campaign-inbox/<folder>/voicemail.mp3 \\
  [--script campaign-inbox/<folder>/call-script.md] \\
  [--repeat-contacts] [--no-qomon-sync]

--repeat-contacts never marks a contact as contacted, so the same people can be
called over and over. --no-qomon-sync keeps anything logged in the campaign out
of Qomon entirely.

  a demo campaign   --repeat-contacts --no-qomon-sync
  a test campaign   --repeat-contacts        (reaches Qomon, so the sync
                                              itself gets exercised)

Neither can be changed later: both are fixed when the campaign is created.`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function readFileOrFail(label: string, path: string): string {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    fail(`Could not read the ${label} at ${path}.`);
  }
}

interface ValidatedInput {
  orgSlug: string;
  name: string;
  slug: string;
  password: string;
  voicemailPath: string;
  callScript: string;
  repeatContacts: boolean;
  syncToQomon: boolean;
  rows: ContactRowResult[];
  importable: number;
}

// Everything that can be checked without writing is checked here, before the
// campaign row exists. A half-built campaign -- created, but with no contacts
// or a missing voicemail -- is worse than a command that refuses to start.
function validateInput(): ValidatedInput {
  let args: Record<string, string>;
  try {
    args = namedArgs(process.argv.slice(2), VALUE_FLAGS, BOOLEAN_FLAGS);
  } catch (error) {
    fail(`${error instanceof Error ? error.message : error}\n\n${USAGE}`);
  }

  const missing = ["org", "name", "password", "csv", "voicemail"].filter((flag) => !args[flag]);
  if (missing.length > 0) {
    fail(`Missing required option${missing.length > 1 ? "s" : ""} ${missing.map((flag) => `--${flag}`).join(", ")}.\n\n${USAGE}`);
  }

  const name = args.name.trim();
  const slug = slugify(name);
  if (!slug) {
    fail(`--name "${args.name}" has no letters or numbers to build a slug from.`);
  }

  if (!args.voicemail.toLowerCase().endsWith(".mp3")) {
    fail(
      `--voicemail must be an .mp3 file (got ${args.voicemail}). Voicemail is stored and played back as audio/mpeg.`,
    );
  }
  let voicemailSize: number;
  try {
    voicemailSize = statSync(args.voicemail).size;
  } catch {
    fail(`Could not read the voicemail at ${args.voicemail}.`);
  }
  if (voicemailSize === 0) {
    fail(`The voicemail at ${args.voicemail} is empty.`);
  }

  const rows = readContactsCsv(readFileOrFail("contact list", args.csv));
  const importable = rows.filter((row) => "record" in row).length;
  if (importable === 0) {
    fail(
      `No usable contacts in ${args.csv}. Expected a header row with at least qomon_id, first_name, last_name and a Canadian phone number.`,
    );
  }

  return {
    orgSlug: args.org,
    name,
    slug,
    password: args.password,
    voicemailPath: args.voicemail,
    callScript: args.script ? readFileOrFail("call script", args.script) : CALL_SCRIPT,
    repeatContacts: process.argv.includes("--repeat-contacts"),
    syncToQomon: !process.argv.includes("--no-qomon-sync"),
    rows,
    importable,
  };
}

function scriptActor(orgId: string): StaffActor {
  return {
    staffId: "script",
    name: "new-campaign script",
    isSuperAdmin: true,
    mustChangePassword: false,
    orgId,
    role: "org_admin",
    permissions: ALL_PERMISSIONS,
  };
}

async function main() {
  const input = validateInput();

  const skippable = input.rows.length - input.importable;
  console.log(
    `Read ${input.rows.length} row(s) from the contact list: ${input.importable} to import, ${skippable} that will be skipped.`,
  );

  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const repository = new SupabaseCampaignRepository();

  const { data: org, error: orgError } = await admin
    .from("organizations")
    .select("id")
    .eq("slug", input.orgSlug)
    .maybeSingle();
  if (orgError) fail(`Failed to look up organization "${input.orgSlug}": ${orgError.message}`);
  if (!org) fail(`No organization found with slug "${input.orgSlug}".`);

  // createCampaign() would quietly settle for "mike-party-2" if the slug were
  // taken. From a command line that almost always means the same campaign is
  // being set up twice, so stop instead of building a near-duplicate.
  if (await repository.findBySlug(input.slug)) {
    fail(
      `A campaign with the slug "${input.slug}" already exists. Pick a different --name, or load this list with npm run import-contacts.`,
    );
  }

  let campaign;
  try {
    campaign = await createCampaign(
      {
        name: input.name,
        volunteerPassword: input.password,
        repeatContacts: input.repeatContacts,
        syncToQomon: input.syncToQomon,
      },
      // Campaign creation is an org admin's action in the app; reaching the
      // database with the service-role key from a terminal is at least that
      // privilege, so the script acts as one in the named organization.
      scriptActor(org.id),
      repository,
    );
  } catch (error) {
    if (error instanceof CampaignServiceError) fail(error.message);
    throw error;
  }
  console.log(`Created campaign "${campaign.name}" (slug ${campaign.slug}).`);
  if (campaign.repeatContacts) {
    console.log("  Its contacts are never marked as contacted, so they can be called repeatedly.");
  }
  console.log(
    campaign.syncToQomon
      ? "  Interactions logged here DO sync to Qomon."
      : "  Nothing logged here is ever synced to Qomon.",
  );

  await repository.updateCallScript(campaign.id, input.callScript);

  const voicemailBucket = process.env.SUPABASE_VOICEMAIL_BUCKET?.trim() || "voicemail";
  // The dialer only plays recordings that have a campaign_voicemails row, so
  // the upload alone isn't enough. Row first: without its MP3 it shows up in
  // the campaign's settings to be fixed, but an MP3 without a row is invisible.
  const { objectPath } = await createVoicemail(
    { campaignId: campaign.id, label: "Default", matchField: null, matchOperator: null, matchValues: null },
    new SupabaseCampaignVoicemailRepository(),
  );
  const { error: uploadError } = await admin.storage
    .from(voicemailBucket)
    .upload(objectPath, readFileSync(input.voicemailPath), {
      contentType: "audio/mpeg",
      upsert: true,
    });
  if (uploadError) {
    fail(
      `Campaign "${campaign.slug}" was created, but the voicemail upload failed: ${uploadError.message}\nUse Replace MP3 on its default recording at /admin, then load the contacts with npm run import-contacts.`,
    );
  }
  console.log(`Uploaded the voicemail to ${voicemailBucket}/${objectPath}.`);

  const { added, updated, skipped } = await importContactRows(admin, campaign.id, input.rows);
  console.log(`Import complete: ${added} added, ${updated} updated, ${skipped} skipped.`);

  console.log(
    `\n"${campaign.name}" is ready. Volunteers sign in with the password you passed; manage the campaign at /admin.`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
