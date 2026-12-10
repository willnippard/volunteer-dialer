import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { importContactRows, readContactsCsv } from "./lib/contacts-import";
import { loadScriptEnv, scriptArgs } from "./lib/script-env";

async function main() {
  const [orgSlug, campaignSlug, filePath] = scriptArgs();
  if (!orgSlug || !campaignSlug || !filePath) {
    console.error("Usage: npm run import-contacts -- [--prod] <org-slug> <campaign-slug> path/to/file.csv");
    process.exit(1);
  }

  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // Naming the organization as well as the campaign means a slug typed from
  // memory can't load contacts into another organization's campaign.
  const { data: org, error: orgError } = await admin
    .from("organizations")
    .select("id")
    .eq("slug", orgSlug)
    .maybeSingle();
  if (orgError) {
    console.error(`Failed to look up organization "${orgSlug}": ${orgError.message}`);
    process.exit(1);
  }
  if (!org) {
    console.error(`No organization found with slug "${orgSlug}".`);
    process.exit(1);
  }

  const { data: campaign, error: campaignError } = await admin
    .from("campaigns")
    .select("id")
    .eq("org_id", org.id)
    .eq("slug", campaignSlug)
    .maybeSingle();
  if (campaignError) {
    console.error(`Failed to look up campaign "${campaignSlug}": ${campaignError.message}`);
    process.exit(1);
  }
  if (!campaign) {
    console.error(`No campaign "${campaignSlug}" in organization "${orgSlug}".`);
    process.exit(1);
  }

  const rows = readContactsCsv(readFileSync(filePath, "utf-8"));
  const { added, updated, skipped } = await importContactRows(admin, { id: campaign.id, orgId: org.id }, rows);

  console.log(`Import complete: ${added} added, ${updated} updated, ${skipped} skipped.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
