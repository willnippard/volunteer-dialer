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
  preferred_language: string;
  city: string;
  riding: string;
  province: string;
  tags: string;
}

// Qomon's own contact export uses human-readable headers ("Qomon ID",
// "Donation Total", "state" for province, etc.) rather than the
// snake_case names this script and the contacts table use internally.
// Map known header text (case-insensitive) to our canonical column
// names; anything unrecognized passes through unchanged so the older
// already-snake_case format documented in the README keeps working too.
const HEADER_ALIASES: Record<string, string> = {
  "qomon id": "qomon_id",
  "first name": "first_name",
  "last name": "last_name",
  "membership status": "member_status",
  "preferred language": "preferred_language",
  "donation total": "total_donations",
  "mobile phone": "phone",
  city: "city",
  riding: "riding",
  state: "province",
  // Confirmed against a real export: tags is a single quoted cell with
  // comma-separated values, e.g. "green party member, youth".
  tags: "tags",
};

// A quoted field can contain the field-separator comma (e.g. a tags cell
// like "green party member, youth"), so a plain line.split(",") would
// silently shift every later column on that row. This is a standard
// RFC-4180 single-line field splitter: a comma only ends a field when
// we're not inside a quoted section, and "" inside quotes is an escaped
// literal quote. Confirmed no cells in real exports contain embedded
// newlines (checked with Python's csv module), so splitting file text into
// lines first and parsing each line independently is safe here -- a true
// multi-line-aware parser isn't needed.
function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (inQuotes) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ",") {
      fields.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  fields.push(current);
  return fields;
}

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];
  const headers = parseCsvLine(lines[0]).map(
    (header) => HEADER_ALIASES[header.trim().toLowerCase()] || header.trim(),
  );
  return lines.slice(1).map((line) => {
    const cells = parseCsvLine(line);
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = (cells[index] || "").trim();
    });
    return row;
  });
}

async function main() {
  const [campaignSlug, filePath] = process.argv.slice(2);
  if (!campaignSlug || !filePath) {
    console.error("Usage: npm run import-contacts -- <campaign-slug> path/to/file.csv");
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

  const text = readFileSync(filePath, "utf-8");
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const headerColumnCount = lines.length > 0 ? parseCsvLine(lines[0]).length : 0;
  const rows = parseCsv(text) as unknown as ImportRow[];

  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const [index, row] of rows.entries()) {
    const rowNumber = index + 2;
    // parseCsvLine handles quoted commas correctly, but a genuinely malformed
    // row (e.g. an unbalanced quote) could still parse to the wrong column
    // count. qomon_id is the sole link to a Qomon contact record with no
    // undo if wrong data gets pushed there, so skip any row whose cell count
    // doesn't match the header rather than process misaligned data.
    if (parseCsvLine(lines[index + 1]).length !== headerColumnCount) {
      console.warn(`Row ${rowNumber}: skipped — column count does not match the header (possible quoted comma).`);
      skipped += 1;
      continue;
    }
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
    const tags = row.tags
      ? row.tags
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean)
      : [];

    const { data: existing, error: lookupError } = await admin
      .from("contacts")
      .select("id, campaign_id")
      .eq("qomon_id", qomonId)
      .maybeSingle();
    if (lookupError) {
      console.warn(`Row ${rowNumber}: skipped — ${lookupError.message}`);
      skipped += 1;
      continue;
    }
    if (existing && existing.campaign_id !== campaign.id) {
      console.warn(`Row ${rowNumber}: skipped — qomon_id ${qomonId} already belongs to a different campaign.`);
      skipped += 1;
      continue;
    }

    const { error: upsertError } = await admin.from("contacts").upsert(
      {
        qomon_id: qomonId,
        campaign_id: campaign.id,
        first_name: row.first_name,
        last_name: row.last_name,
        phone_e164: phone.e164,
        total_donations: totalDonations,
        member_status: row.member_status || null,
        preferred_language: row.preferred_language || null,
        city: row.city || null,
        riding: row.riding || null,
        province: row.province || null,
        tags,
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
