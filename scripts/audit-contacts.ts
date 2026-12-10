import { readFileSync, existsSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { loadScriptEnv, scriptArgs } from "./lib/script-env";

// READ-ONLY audit of the contacts table. Writes nothing, ever.
//
// Answers two questions:
//   1. Could a volunteer call the same person twice? That happens when two
//      of an organization's contacts share a phone number: the same person under
//      two Qomon records is two contacts.
//   2. How does the dialer's copy compare to a cleaned Qomon export?
//      Contacts deleted in Qomon, or whose details have since been corrected,
//      go stale here silently.
//
// Usage:
//   npx tsx scripts/audit-contacts.ts [path/to/cleaned_mailing_list.csv] [--prod]

const PAGE_SIZE = 1000;

interface ContactRow {
  id: string;
  org_id: string;
  qomon_id: number;
  first_name: string;
  last_name: string;
  phone_e164: string;
  member_status: string | null;
  preferred_language: string | null;
  city: string | null;
  province: string | null;
  contacted: boolean;
  contacted_at: string | null;
  claimed_by: string | null;
}

interface ListRow {
  contact_id: string;
  campaign_id: string;
  contacted: boolean;
  contacted_at: string | null;
  claimed_by: string | null;
}

function digits(value: string | null | undefined): string {
  return (value ?? "").replace(/\D/g, "");
}

// "(519) 555-0103" and "+15195550103" have to compare equal.
function phoneKey(value: string | null | undefined): string {
  const d = digits(value);
  return d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
}

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return [];
  const split = (line: string): string[] => {
    const out: string[] = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"') {
          if (line[i + 1] === '"') { cur += '"'; i++; } else { quoted = false; }
        } else cur += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ",") { out.push(cur); cur = ""; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  };
  const header = split(lines[0]).map((h) => h.trim().replace(/^﻿/, ""));
  return lines.slice(1).map((line) => {
    const cells = split(line);
    const row: Record<string, string> = {};
    header.forEach((h, i) => { row[h] = (cells[i] ?? "").trim(); });
    return row;
  });
}

function heading(title: string): void {
  console.log(`\n${"=".repeat(70)}\n${title}\n${"=".repeat(70)}`);
}

async function main() {
  const { supabaseUrl, serviceRoleKey, projectRef } = loadScriptEnv();
  const [csvPath] = scriptArgs();

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const readAll = async <T>(table: string, columns: string, orderBy: string[]): Promise<T[]> => {
    const rows: T[] = [];
    for (let from = 0; ; from += PAGE_SIZE) {
      let query = supabase.from(table).select(columns);
      for (const column of orderBy) query = query.order(column);
      const { data, error } = await query.range(from, from + PAGE_SIZE - 1);
      if (error) throw new Error(`${table} read failed: ${error.message}`);
      rows.push(...((data ?? []) as unknown as T[]));
      if (!data || data.length < PAGE_SIZE) return rows;
    }
  };

  const lists = await readAll<ListRow>(
    "campaign_contacts",
    "contact_id,campaign_id,contacted,contacted_at,claimed_by",
    ["campaign_id", "contact_id"],
  );
  const calledByContact = new Map(lists.filter((row) => row.contacted).map((row) => [row.contact_id, row]));
  const contacts = (
    await readAll<Omit<ContactRow, "contacted" | "contacted_at" | "claimed_by">>(
      "contacts",
      "id,org_id,qomon_id,first_name,last_name,phone_e164,member_status,preferred_language,city,province",
      ["id"],
    )
  )
    .filter((row) => row.org_id)
    .map((row): ContactRow => {
      const called = calledByContact.get(row.id);
      return {
        ...row,
        contacted: called !== undefined,
        contacted_at: called?.contacted_at ?? null,
        claimed_by: called?.claimed_by ?? null,
      };
    });

  heading(`CONTACTS IN ${projectRef}`);
  console.log(`  total rows            ${contacts.length.toLocaleString()}`);
  console.log(`  contacted             ${contacts.filter((c) => c.contacted).length.toLocaleString()}`);
  console.log(`  not yet contacted     ${contacts.filter((c) => !c.contacted).length.toLocaleString()}`);
  const campaigns = new Map<string, number>();
  for (const row of lists) campaigns.set(row.campaign_id, (campaigns.get(row.campaign_id) ?? 0) + 1);
  console.log(`  campaigns             ${campaigns.size}`);
  for (const [id, n] of [...campaigns].sort((a, b) => b[1] - a[1])) {
    console.log(`      ${id}  ${n.toLocaleString()}`);
  }

  // ---- duplicate phone numbers: the "called twice" risk -----------------
  heading("DUPLICATE PHONE NUMBERS  <- risk of calling the same person twice");
  const byPhone = new Map<string, ContactRow[]>();
  for (const c of contacts) {
    const key = phoneKey(c.phone_e164);
    if (!key) continue;
    const orgKey = `${c.org_id} ${key}`;
    byPhone.set(orgKey, [...(byPhone.get(orgKey) ?? []), c]);
  }
  const dupPhones = [...byPhone.entries()].filter(([, rows]) => rows.length > 1);
  const rowsInDupes = dupPhones.reduce((n, [, rows]) => n + rows.length, 0);
  console.log(`  phone numbers on more than one row : ${dupPhones.length.toLocaleString()}`);
  console.log(`  contact rows involved              : ${rowsInDupes.toLocaleString()}`);
  console.log(`  redundant rows (calls at risk)     : ${(rowsInDupes - dupPhones.length).toLocaleString()}`);

  const sameName = dupPhones.filter(([, rows]) =>
    new Set(rows.map((r) => `${r.first_name} ${r.last_name}`.toLowerCase().trim())).size === 1);
  const alreadyBothCalled = dupPhones.filter(([, rows]) => rows.filter((r) => r.contacted).length > 1);
  const oneCalledOnePending = dupPhones.filter(([, rows]) =>
    rows.some((r) => r.contacted) && rows.some((r) => !r.contacted));
  console.log(`      ...where every row has the same name : ${sameName.length.toLocaleString()}`);
  console.log(`      ...ALREADY called more than once     : ${alreadyBothCalled.length.toLocaleString()}`);
  console.log(`      ...one called, another still pending : ${oneCalledOnePending.length.toLocaleString()}`);

  if (dupPhones.length > 0) {
    console.log("\n  first 15 duplicate phone groups:");
    for (const [phone, rows] of dupPhones.slice(0, 15)) {
      const masked = `***-***-${phone.slice(-4)}`;
      console.log(`    ${masked}`);
      for (const r of rows) {
        console.log(`       qomon ${r.qomon_id}  ${`${r.first_name} ${r.last_name}`.padEnd(26)} ` +
                    `${r.contacted ? `CALLED ${(r.contacted_at ?? "").slice(0, 10)}` : "not called"}` +
                    `${r.claimed_by ? ` by ${r.claimed_by}` : ""}`);
      }
    }
  }

  // ---- duplicate people under different phone numbers -------------------
  heading("SAME NAME, DIFFERENT PHONE  <- possible duplicate people");
  const byName = new Map<string, ContactRow[]>();
  for (const c of contacts) {
    const key = `${c.org_id} ${c.first_name} ${c.last_name}`.toLowerCase().replace(/\s+/g, " ").trim();
    byName.set(key, [...(byName.get(key) ?? []), c]);
  }
  const dupNames = [...byName.entries()].filter(([, rows]) =>
    rows.length > 1 && new Set(rows.map((r) => phoneKey(r.phone_e164))).size > 1);
  console.log(`  names on more than one row with different phones: ${dupNames.length.toLocaleString()}`);
  const sameCity = dupNames.filter(([, rows]) =>
    new Set(rows.map((r) => (r.city ?? "").toLowerCase())).size === 1 && rows[0].city);
  console.log(`      ...and all in the same city (likely dupes)  : ${sameCity.length.toLocaleString()}`);

  // ---- compare against the cleaned export -------------------------------
  if (!csvPath) {
    console.log("\n(no cleaned CSV given - skipping the Qomon comparison)");
    return;
  }
  if (!existsSync(csvPath)) throw new Error(`cleaned CSV not found: ${csvPath}`);
  const cleaned = parseCsv(readFileSync(csvPath, "utf-8"));
  const byQomon = new Map(cleaned.map((r) => [r["Qomon ID"], r]));

  heading(`COMPARED TO ${csvPath}`);
  console.log(`  rows in cleaned export : ${cleaned.length.toLocaleString()}`);

  const stale = contacts.filter((c) => !byQomon.has(String(c.qomon_id)));
  console.log(`\n  in dialer but NOT in cleaned export : ${stale.length.toLocaleString()}`);
  console.log("      (deleted in Qomon, or filtered out of the cleaned set)");
  for (const c of stale.slice(0, 20)) {
    console.log(`       qomon ${c.qomon_id}  ${`${c.first_name} ${c.last_name}`.padEnd(26)} ` +
                `${c.contacted ? "CALLED" : "not called"}`);
  }
  if (stale.length > 20) console.log(`       ... and ${stale.length - 20} more`);

  let phoneDiff = 0, cityDiff = 0, statusDiff = 0, langDiff = 0, nameDiff = 0;
  for (const c of contacts) {
    const row = byQomon.get(String(c.qomon_id));
    if (!row) continue;
    if (row["Phone"] && phoneKey(row["Phone"]) !== phoneKey(c.phone_e164)) phoneDiff++;
    if (row["City"] && row["City"] !== (c.city ?? "")) cityDiff++;
    if (row["Membership Status"] && row["Membership Status"] !== (c.member_status ?? "")) statusDiff++;
    if (row["Language"] && row["Language"].toLowerCase() !== (c.preferred_language ?? "").toLowerCase()) langDiff++;
    if (`${row["First Name"]} ${row["Last Name"]}` !== `${c.first_name} ${c.last_name}`) nameDiff++;
  }
  console.log("\n  drift vs cleaned data (rows differing):");
  console.log(`      phone              ${phoneDiff.toLocaleString()}`);
  console.log(`      city               ${cityDiff.toLocaleString()}`);
  console.log(`      membership status  ${statusDiff.toLocaleString()}`);
  console.log(`      preferred language ${langDiff.toLocaleString()}`);
  console.log(`      name               ${nameDiff.toLocaleString()}`);

  const missing = cleaned.filter((r) => !contacts.some((c) => String(c.qomon_id) === r["Qomon ID"]));
  console.log(`\n  in cleaned export but NOT in dialer : ${missing.length.toLocaleString()}`);
  console.log("\nRead-only: nothing was written.");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
