import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { parseQomonCsv } from "./lib/qomon-csv";
import { loadScriptEnv, scriptArgs } from "./lib/script-env";

// Loads the membership lookup the door screen badges people from.
//
// Deliberately forgiving about input: this list gets produced by hand, under
// time pressure, from whatever tool happens to have the answer. It accepts a
// Qomon CSV export (any file with a "Qomon ID" column), or a plain list of ids
// one per line. Anything that isn't a positive integer is reported and skipped
// rather than failing the run.
//
// --replace empties the table first, so a refreshed list can remove people who
// are no longer members. Without it the load is purely additive.
const BATCH_SIZE = 500;

function extractIds(text: string): { ids: number[]; skipped: string[] } {
  const skipped: string[] = [];
  const seen = new Set<number>();

  const rows = parseQomonCsv(text);
  const hasQomonIdColumn = rows.length > 0 && rows.some((row) => "qomon_id" in row);

  const raw = hasQomonIdColumn
    ? rows.map((row, i) => ({ value: row.qomon_id ?? "", where: `row ${i + 2}` }))
    : text
        .split(/\r?\n/)
        .map((line, i) => ({ value: line.trim(), where: `line ${i + 1}` }))
        .filter((entry) => entry.value.length > 0);

  const ids: number[] = [];
  for (const { value, where } of raw) {
    // Tolerate ids that arrive quoted, or with stray separators around them.
    const cleaned = value.replace(/["'\s,]/g, "");
    if (!cleaned) continue;
    const id = Number(cleaned);
    if (!Number.isInteger(id) || id <= 0) {
      skipped.push(`${where}: not a Qomon id (${value.slice(0, 40)})`);
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return { ids, skipped };
}

async function main() {
  const replace = process.argv.slice(2).includes("--replace");
  const [filePath] = scriptArgs();

  if (!filePath) {
    console.error(
      "Usage: npm run import-event-members -- [--prod] [--replace] path/to/members.csv\n" +
        "  Accepts a Qomon CSV export with a \"Qomon ID\" column, or one id per line.\n" +
        "  --replace  clear the list first, so people who are no longer members drop off",
    );
    process.exit(1);
  }

  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { ids, skipped } = extractIds(readFileSync(filePath, "utf-8"));
  for (const note of skipped) console.warn(`  skipped — ${note}`);

  if (ids.length === 0) {
    console.error("No Qomon ids found in that file.");
    process.exit(1);
  }

  if (replace) {
    // gte 0 matches every row; PostgREST requires a filter on a delete.
    const { error } = await admin.from("event_members").delete().gte("qomon_id", 0);
    if (error) {
      console.error(`Failed clearing the existing list: ${error.message}`);
      process.exit(1);
    }
    console.log("Cleared the existing membership list.");
  }

  let written = 0;
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const batch = ids.slice(i, i + BATCH_SIZE).map((qomon_id) => ({ qomon_id }));
    const { error } = await admin
      .from("event_members")
      .upsert(batch, { onConflict: "qomon_id" });
    if (error) {
      console.error(`Failed writing ids ${i + 1}-${i + batch.length}: ${error.message}`);
      process.exit(1);
    }
    written += batch.length;
    console.log(`  ${written}/${ids.length}`);
  }

  const { count } = await admin
    .from("event_members")
    .select("qomon_id", { count: "exact", head: true });

  console.log(
    `\nDone. ${written} member id(s) loaded, ${skipped.length} skipped. ` +
      `The list now holds ${count ?? "?"}.`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
