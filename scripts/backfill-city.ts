import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseCsvLine } from "./lib/contacts-import";
import {
  backfillCities,
  DEFAULT_THRESHOLDS,
  fsaOf,
  type AddressRow,
  type Thresholds,
} from "./lib/city-backfill";

// Reads a Qomon export, works out the missing cities from the contacts that
// already have one, and writes CSVs for review and re-import.
//
// Unlike every other script in this directory, this one never opens a database
// or an API connection -- it reads a file and writes files. Nothing it produces
// reaches Qomon until someone uploads the import CSV themselves.

const HEADER_ALIASES: Record<string, string> = {
  "qomon id": "qomonId",
  qomon_id: "qomonId",
  "postal code": "postalCode",
  postalcode: "postalCode",
  postal_code: "postalCode",
  city: "city",
};

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function writeCsv(path: string, headers: string[], rows: string[][]): void {
  const text = [headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
  writeFileSync(path, `${text}\n`, "utf-8");
}

export function readAddressCsv(text: string): AddressRow[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length === 0) return [];

  const headers = parseCsvLine(lines[0]).map(
    (header) => HEADER_ALIASES[header.trim().toLowerCase()] || header.trim(),
  );
  for (const required of ["qomonId", "postalCode", "city"]) {
    if (!headers.includes(required)) {
      throw new Error(
        `The export is missing a "${required}" column. Export Qomon ID, Postal code and City together — the backfill needs the rows that HAVE a city to work out the ones that don't.`,
      );
    }
  }

  return lines.slice(1).flatMap((line) => {
    const cells = parseCsvLine(line);
    // A malformed row parses to the wrong column count and would misalign the
    // postal code against someone else's city, so drop it rather than learn
    // from it. Same rule the contact importer applies.
    if (cells.length !== headers.length) return [];
    const row: Record<string, string> = {};
    headers.forEach((header, index) => {
      row[header] = (cells[index] || "").trim();
    });
    if (!row.qomonId) return [];
    return [{ qomonId: row.qomonId, postalCode: row.postalCode, city: row.city || null }];
  });
}

function main(): void {
  const args = process.argv.slice(2);
  const filePath = args.find((arg) => !arg.startsWith("--"));
  if (!filePath) {
    console.error("Usage: npm run backfill-city -- <qomon-export.csv> [--out <dir>]");
    console.error("The export needs Qomon ID, Postal code and City columns.");
    process.exit(1);
  }
  const outIndex = args.indexOf("--out");
  const outDir = outIndex >= 0 ? args[outIndex + 1] : "city-backfill";

  const thresholds: Thresholds = DEFAULT_THRESHOLDS;
  const rows = readAddressCsv(readFileSync(filePath, "utf-8"));
  const { filled, unresolved, referenceRows } = backfillCities(rows, thresholds);

  mkdirSync(outDir, { recursive: true });

  writeCsv(
    join(outDir, "city-backfill-import.csv"),
    ["Qomon ID", "City"],
    filled.map((r) => [r.qomonId, r.city]),
  );
  writeCsv(
    join(outDir, "city-backfill-review.csv"),
    ["Qomon ID", "Postal code", "City", "Method", "Confidence", "Samples", "Rural"],
    filled.map((r) => [
      r.qomonId,
      r.postalCode,
      r.city,
      r.method,
      r.confidence.toFixed(2),
      String(r.samples),
      r.rural ? "yes" : "no",
    ]),
  );
  writeCsv(
    join(outDir, "city-backfill-unresolved.csv"),
    ["Qomon ID", "Postal code", "Reason"],
    unresolved.map((r) => [r.qomonId, r.postalCode || "", r.reason]),
  );

  const blanks = filled.length + unresolved.length;
  const byMethod = (method: string) => filled.filter((r) => r.method === method).length;
  const ruralFills = filled.filter((r) => r.rural).length;

  console.log(`Read ${rows.length} rows from ${filePath}`);
  console.log(`  ${referenceRows} already have a city (the reference)`);
  console.log(`  ${blanks} are missing one`);
  console.log("");
  console.log(`Filled ${filled.length} of ${blanks}:`);
  console.log(`  ${byMethod("postalcode")} from an exact postal code match`);
  console.log(`  ${byMethod("fsa")} from the surrounding FSA`);
  console.log(`  ${ruralFills} of those sit in a rural FSA — check these first`);
  console.log(`Left ${unresolved.length} unresolved rather than guessing.`);

  // The unresolved rows cluster into a handful of FSAs; naming the biggest
  // ones turns "137 left over" into a short list someone can actually act on.
  const byFsa = new Map<string, number>();
  for (const row of unresolved) {
    const fsa = row.postalCode ? fsaOf(row.postalCode) : "(no postal code)";
    byFsa.set(fsa, (byFsa.get(fsa) || 0) + 1);
  }
  const worst = [...byFsa.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (worst.length > 0) {
    console.log("");
    console.log("Biggest unresolved groups:");
    for (const [fsa, count] of worst) console.log(`  ${fsa}  ${count}`);
  }

  console.log("");
  console.log(`Wrote ${outDir}/city-backfill-import.csv — upload that to Qomon after review.`);
  console.log(`Nothing has been sent to Qomon or written to the database.`);
}

main();
