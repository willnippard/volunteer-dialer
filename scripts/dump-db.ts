import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createClient } from "@supabase/supabase-js";

// admins is deliberately excluded -- it holds password hashes, which have no
// business sitting in a local dump file.
const TABLES = [
  "contacts",
  "call_audit",
  "contact_interactions",
  "qomon_support_levels",
  "qomon_sync_log",
  "qomon_interaction_tags",
] as const;

const PAGE_SIZE = 1000;

async function main() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in the environment.");
    process.exit(1);
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const outDir = join("dumps", new Date().toISOString().replace(/[:.]/g, "-"));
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
