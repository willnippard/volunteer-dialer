import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { normalizeCanadianNumber } from "../src/lib/phone";

interface ImportRow {
  qomon_id: string;
  first_name: string;
  last_name: string;
  phone: string;
  total_donations: string;
  member_status: string;
}

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];
  const headers = lines[0].split(",").map((header) => header.trim());
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = (cells[index] || "").trim();
    });
    return row;
  });
}

async function main() {
  const filePath = process.argv[2];
  if (!filePath) {
    console.error("Usage: npm run import-contacts -- path/to/file.csv");
    process.exit(1);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in the environment.");
    process.exit(1);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const rows = parseCsv(readFileSync(filePath, "utf-8")) as unknown as ImportRow[];

  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const [index, row] of rows.entries()) {
    const rowNumber = index + 2;
    const qomonId = Number(row.qomon_id);
    if (!row.qomon_id || !Number.isFinite(qomonId)) {
      console.warn(`Row ${rowNumber}: skipped — invalid or missing qomon_id.`);
      skipped += 1;
      continue;
    }
    if (!row.first_name || !row.last_name) {
      console.warn(`Row ${rowNumber}: skipped — missing first_name or last_name.`);
      skipped += 1;
      continue;
    }
    const phone = normalizeCanadianNumber(row.phone || "");
    if (!phone.ok) {
      console.warn(`Row ${rowNumber}: skipped — ${phone.reason}`);
      skipped += 1;
      continue;
    }
    const totalDonations = row.total_donations ? Number(row.total_donations) : 0;
    if (!Number.isFinite(totalDonations)) {
      console.warn(`Row ${rowNumber}: skipped — invalid total_donations.`);
      skipped += 1;
      continue;
    }

    const { data: existing, error: lookupError } = await admin
      .from("contacts")
      .select("id")
      .eq("qomon_id", qomonId)
      .maybeSingle();
    if (lookupError) {
      console.warn(`Row ${rowNumber}: skipped — ${lookupError.message}`);
      skipped += 1;
      continue;
    }

    const { error: upsertError } = await admin.from("contacts").upsert(
      {
        qomon_id: qomonId,
        first_name: row.first_name,
        last_name: row.last_name,
        phone_e164: phone.e164,
        total_donations: totalDonations,
        member_status: row.member_status || null,
      },
      { onConflict: "qomon_id" },
    );

    if (upsertError) {
      console.warn(`Row ${rowNumber}: skipped — ${upsertError.message}`);
      skipped += 1;
      continue;
    }

    if (existing) updated += 1;
    else added += 1;
  }

  console.log(`Import complete: ${added} added, ${updated} updated, ${skipped} skipped.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
