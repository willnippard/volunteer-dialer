import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeCanadianNumber } from "../../src/lib/phone";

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

export interface ContactRecord {
  qomon_id: number;
  first_name: string;
  last_name: string;
  phone_e164: string;
  total_donations: number;
  member_status: string | null;
  preferred_language: string | null;
  city: string | null;
  riding: string | null;
  province: string | null;
  tags: string[];
}

export type ContactRowResult =
  | { rowNumber: number; record: ContactRecord }
  | { rowNumber: number; skipReason: string };

export interface ImportSummary {
  added: number;
  updated: number;
  skipped: number;
}

// A quoted field can contain the field-separator comma (e.g. a tags cell
// like "green party member, youth"), so a plain line.split(",") would
// silently shift every later column on that row. This is a standard
// RFC-4180 single-line field splitter: a comma only ends a field when
// we're not inside a quoted section, and "" inside quotes is an escaped
// literal quote. Confirmed no cells in real exports contain embedded
// newlines (checked with Python's csv module), so splitting file text into
// lines first and parsing each line independently is safe here -- a true
// multi-line-aware parser isn't needed.
export function parseCsvLine(line: string): string[] {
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

function optional(value: string | undefined): string | null {
  return value ? value : null;
}

// Turns CSV text into one result per data row: either a record ready to
// upsert or the reason that row can't be used. Deliberately pure, so the
// whole file can be checked before anything is written -- new-campaign
// validates the list up front rather than discovering it's unusable after
// the campaign already exists.
export function readContactsCsv(text: string): ContactRowResult[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];

  const headers = parseCsvLine(lines[0]).map(
    (header) => HEADER_ALIASES[header.trim().toLowerCase()] || header.trim(),
  );
  const headerColumnCount = headers.length;

  return lines.slice(1).map((line, index) => {
    const rowNumber = index + 2;
    const cells = parseCsvLine(line);

    // parseCsvLine handles quoted commas correctly, but a genuinely malformed
    // row (e.g. an unbalanced quote) could still parse to the wrong column
    // count. qomon_id is the sole link to a Qomon contact record with no
    // undo if wrong data gets pushed there, so skip any row whose cell count
    // doesn't match the header rather than process misaligned data.
    if (cells.length !== headerColumnCount) {
      return {
        rowNumber,
        skipReason: "column count does not match the header (possible quoted comma).",
      };
    }

    const row: Record<string, string> = {};
    headers.forEach((header, cellIndex) => {
      row[header] = (cells[cellIndex] || "").trim();
    });

    const qomonId = Number(row.qomon_id);
    if (!row.qomon_id || !Number.isFinite(qomonId)) {
      return { rowNumber, skipReason: "invalid or missing qomon_id." };
    }
    if (!row.first_name || !row.last_name) {
      return { rowNumber, skipReason: "missing first_name or last_name." };
    }
    const phone = normalizeCanadianNumber(row.phone || "");
    if (!phone.ok) {
      return { rowNumber, skipReason: phone.reason };
    }
    const totalDonations = row.total_donations ? Number(row.total_donations) : 0;
    if (!Number.isFinite(totalDonations)) {
      return { rowNumber, skipReason: "invalid total_donations." };
    }

    return {
      rowNumber,
      record: {
        qomon_id: qomonId,
        first_name: row.first_name,
        last_name: row.last_name,
        phone_e164: phone.e164,
        total_donations: totalDonations,
        member_status: optional(row.member_status),
        preferred_language: optional(row.preferred_language),
        city: optional(row.city),
        riding: optional(row.riding),
        province: optional(row.province),
        tags: row.tags
          ? row.tags
              .split(",")
              .map((tag) => tag.trim())
              .filter(Boolean)
          : [],
      },
    };
  });
}

// Writes the rows readContactsCsv accepted into one campaign, warning per row
// on anything it has to skip. An organization has one contact per Qomon ID, so
// this updates that person's details in every campaign they're on.
export async function importContactRows(
  admin: SupabaseClient,
  campaign: { id: string; orgId: string },
  results: ContactRowResult[],
): Promise<ImportSummary> {
  let added = 0;
  let updated = 0;
  let skipped = 0;

  for (const result of results) {
    if ("skipReason" in result) {
      console.warn(`Row ${result.rowNumber}: skipped — ${result.skipReason}`);
      skipped += 1;
      continue;
    }
    const { rowNumber, record } = result;

    const { data: contact, error: contactError } = await admin
      .from("contacts")
      .upsert({ ...record, org_id: campaign.orgId }, { onConflict: "org_id,qomon_id" })
      .select("id")
      .single();
    if (contactError) {
      console.warn(`Row ${rowNumber}: skipped — ${contactError.message}`);
      skipped += 1;
      continue;
    }
    const { data: listed, error: listError } = await admin
      .from("campaign_contacts")
      .upsert(
        { org_id: campaign.orgId, campaign_id: campaign.id, contact_id: contact.id },
        { onConflict: "campaign_id,contact_id", ignoreDuplicates: true },
      )
      .select("contact_id");
    if (listError) {
      console.warn(`Row ${rowNumber}: skipped — ${listError.message}`);
      skipped += 1;
      continue;
    }

    if (listed.length > 0) added += 1;
    else updated += 1;
  }

  return { added, updated, skipped };
}
