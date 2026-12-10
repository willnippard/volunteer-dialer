import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { loadScriptEnv } from "./lib/script-env";

// admins is deliberately excluded -- it holds password hashes, which have no
// business sitting in a local dump file.
const TABLES = [
  "contacts",
  "campaign_contacts",
  "call_audit",
  "contact_interactions",
  "qomon_support_levels",
  "qomon_sync_log",
  "qomon_interaction_tags",
] as const;

const PAGE_SIZE = 1000;

async function main() {
  const { supabaseUrl, serviceRoleKey, projectRef } = loadScriptEnv();

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  // Two projects' dumps sitting in indistinguishable timestamp directories is
  // the same confusion the env guard exists to prevent, so name the ref.
  const outDir = join("dumps", `${projectRef}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  mkdirSync(outDir, { recursive: true });

  for (const table of TABLES) {
    const rows: unknown[] = [];
    let from = 0;

    while (true) {
      const { data, error } = await supabase
        .from(table)
        .select("*")
        .range(from, from + PAGE_SIZE - 1);

      if (error) throw new Error(`Failed to dump ${table}: ${error.message}`);
      rows.push(...(data ?? []));
      if (!data || data.length < PAGE_SIZE) break;
      from += PAGE_SIZE;
    }

    writeFileSync(join(outDir, `${table}.json`), JSON.stringify(rows, null, 2));
    console.log(`${table}: ${rows.length} rows`);
  }

  console.log(`\nDump written to ${outDir}/`);
}

void main();
