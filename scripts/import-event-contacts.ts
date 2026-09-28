import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { buildSearchText } from "../src/lib/check-in/domain";
import { normalizeCanadianNumber } from "../src/lib/phone";
import { parseQomonCsv } from "./lib/qomon-csv";
import { loadScriptEnv, scriptArgs } from "./lib/script-env";

// Seeds the door roster from a Qomon CSV export.
//
// Unlike import-contacts, this deliberately does NOT require a usable phone
// number. That script is feeding a phone canvass, where a contact with no
// number is useless; this one is feeding a door, where someone with no number
// on file still walks in and still has to be findable by name.
//
// Re-runnable: rows are upserted on qomon_id, so a fresh export the morning of
// the event just updates what is already there. Walk-ins added at the door have
// no qomon_id and are never touched by this.
const BATCH_SIZE = 500;

interface EventContactInsert {
  qomon_id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  mobile_e164: string | null;
  city: string | null;
  membership_status: string | null;
  registered: boolean;
  source: string;
  search_text: string;
}

async function main() {
  // scriptArgs() strips --flags, so the flag is read from argv directly.
  const registeredFlag = process.argv.slice(2).includes("--registered");
  const [filePath] = scriptArgs();

  if (!filePath) {
    console.error(
      "Usage: npm run import-event-contacts -- [--prod] [--registered] path/to/export.csv\n" +
        "  --registered  mark every row in this file as on the event's registrant list",
    );
    process.exit(1);
  }

  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const rows = parseQomonCsv(readFileSync(filePath, "utf-8"));
  if (rows.length === 0) {
    console.error("No rows found in that file.");
    process.exit(1);
  }

  const pending: EventContactInsert[] = [];
  let skipped = 0;
  let noPhone = 0;

  for (const [index, row] of rows.entries()) {
    const rowNumber = index + 2;

    if (row.__malformed) {
      console.warn(`Row ${rowNumber}: skipped — column count does not match the header.`);
      skipped += 1;
      continue;
    }

    const qomonId = Number(row.qomon_id);
    if (!row.qomon_id || !Number.isInteger(qomonId)) {
      console.warn(`Row ${rowNumber}: skipped — invalid or missing Qomon ID.`);
      skipped += 1;
      continue;
    }
    if (!row.first_name || !row.last_name) {
      console.warn(`Row ${rowNumber}: skipped — missing a first or last name.`);
      skipped += 1;
      continue;
    }

    // Kept rather than skipped: an unusable number is stored as null so the
    // person is still searchable at the door.
    const phone = normalizeCanadianNumber(row.phone || "");
    if (!phone.ok) noPhone += 1;

    pending.push({
      qomon_id: qomonId,
      first_name: row.first_name,
      last_name: row.last_name,
      email: row.email ? row.email.toLowerCase() : null,
      mobile_e164: phone.ok ? phone.e164 : null,
      city: row.city || null,
      membership_status: row.member_status || null,
      registered: registeredFlag,
      source: "import",
      search_text: buildSearchText(row.first_name, row.last_name),
    });
  }

  let written = 0;
  for (let i = 0; i < pending.length; i += BATCH_SIZE) {
    const batch = pending.slice(i, i + BATCH_SIZE);
    const { error } = await admin
      .from("event_contacts")
      .upsert(batch, { onConflict: "qomon_id" });
    if (error) {
      console.error(`Failed writing rows ${i + 1}-${i + batch.length}: ${error.message}`);
      process.exit(1);
    }
    written += batch.length;
    console.log(`  ${written}/${pending.length}`);
  }

  console.log(
    `\nDone. ${written} on the roster` +
      (registeredFlag ? " (marked as registered)" : "") +
      `, ${noPhone} without a usable phone number (kept), ${skipped} skipped.`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
