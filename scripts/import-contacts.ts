import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { importContactRows, readContactsCsv } from "./lib/contacts-import";
import { loadScriptEnv, scriptArgs } from "./lib/script-env";

async function main() {
  const [campaignSlug, filePath] = scriptArgs();
  if (!campaignSlug || !filePath) {
    console.error("Usage: npm run import-contacts -- [--prod] <campaign-slug> path/to/file.csv");
    process.exit(1);
  }

  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: campaign, error: campaignError } = await admin
    .from("campaigns")
    .select("id")
    .eq("slug", campaignSlug)
    .maybeSingle();
  if (campaignError) {
    console.error(`Failed to look up campaign "${campaignSlug}": ${campaignError.message}`);
    process.exit(1);
  }
  if (!campaign) {
    console.error(`No campaign found with slug "${campaignSlug}".`);
    process.exit(1);
  }

  const rows = readContactsCsv(readFileSync(filePath, "utf-8"));
  const { added, updated, skipped } = await importContactRows(admin, campaign.id, rows);

  console.log(`Import complete: ${added} added, ${updated} updated, ${skipped} skipped.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
