import { createInterface } from "node:readline/promises";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { normalizeCanadianNumber } from "../src/lib/phone";
import { loadScriptEnv, scriptArgs } from "./lib/script-env";
import {
  estimateCostUsd,
  groupByNumber,
  readLookup,
  type LineType,
  type LookupResult,
} from "./lib/line-type";

const LOOKUP_URL = "https://api.telnyx.com/v2/number_lookup";
const PAGE_SIZE = 1000; // Supabase caps a select at 1000 rows; the list is ~12k.
const DEFAULT_CONCURRENCY = 8;
const MAX_ATTEMPTS = 4;

const USAGE = `Usage:
  npm run lookup-line-types -- --number +15551234567     one number, prints raw JSON, writes nothing
  npm run lookup-line-types -- [campaign-slug]           the batch run
  npm run lookup-line-types -- --dry-run                 counts and cost, no lookups
Flags: --prod  --dry-run  --yes  --recheck  --concurrency <n>  --limit <n>`;

function flagValue(name: string, fallback: number): number {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = Number(process.argv[index + 1]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

class TransientError extends Error {}

// Telnyx bills per successful lookup, so the retry policy has to distinguish
// "ask again" from "asking again will just cost more and fail the same way".
// 429 and 5xx are transient -- the number keeps a null checked_at and a later
// run picks it up. Any other 4xx is the API telling us something permanent
// about this number, so it gets recorded as unknown and never re-billed.
async function lookupNumber(e164: string, apiKey: string): Promise<LookupResult | null> {
  const url = `${LOOKUP_URL}/${encodeURIComponent(e164)}?type=carrier`;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let response: Response;
    try {
      response = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
    } catch (error) {
      if (attempt === MAX_ATTEMPTS) throw new TransientError(String(error));
      await backoff(attempt, null);
      continue;
    }

    if (response.ok) return readLookup(await response.json());

    if (response.status === 429 || response.status >= 500) {
      if (attempt === MAX_ATTEMPTS) throw new TransientError(`HTTP ${response.status}`);
      await backoff(attempt, response.headers.get("retry-after"));
      continue;
    }

    if (response.status === 401 || response.status === 403) {
      // Not per-number -- the key is wrong, and every remaining lookup will
      // fail the same way. Stop the run rather than burn through 12k of them.
      throw new Error(`Telnyx rejected the API key (HTTP ${response.status}). Check TELNYX_API_KEY.`);
    }

    return null; // Permanent: record as unknown.
  }
  return null;
}

function backoff(attempt: number, retryAfter: string | null): Promise<void> {
  const header = Number(retryAfter);
  const ms = Number.isFinite(header) && header > 0 ? header * 1000 : 2 ** attempt * 250;
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A fixed pool rather than Promise.all over 12k entries: it keeps us inside
// Telnyx's rate limit and, more importantly, it writes each result as it
// arrives. Anything already paid for is on disk if the run dies halfway.
async function runPool<T>(items: T[], size: number, worker: (item: T) => Promise<void>) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (cursor < items.length) {
      const item = items[cursor++];
      await worker(item);
    }
  });
  await Promise.all(workers);
}

async function fetchPendingContacts(
  admin: SupabaseClient,
  campaignId: string | null,
  recheck: boolean,
): Promise<{ id: string; phone_e164: string }[]> {
  const contacts: { id: string; phone_e164: string }[] = [];

  for (let page = 0; ; page++) {
    let query = admin
      .from("contacts")
      .select("id, phone_e164")
      .order("id")
      .range(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE - 1);
    if (!recheck) query = query.is("line_type_checked_at", null);
    if (campaignId) query = query.eq("campaign_id", campaignId);

    const { data, error } = await query;
    if (error) throw new Error(`Failed reading contacts: ${error.message}`);
    if (!data || data.length === 0) break;
    contacts.push(...data);
    if (data.length < PAGE_SIZE) break;
  }

  return contacts;
}

async function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  return answer.trim().toLowerCase() === "y";
}

async function main() {
  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();

  const apiKey = process.env.TELNYX_API_KEY;
  if (!apiKey) {
    console.error("Missing TELNYX_API_KEY in the target env file (see 'Which database the scripts write to' in the README).");
    process.exit(1);
  }

  // --number is the smoke test: one lookup, full raw response printed, no
  // database touched. Run it against a phone whose line type you already know
  // before committing to the batch -- it is the only way to confirm which
  // field Telnyx actually populates and how it spells the value.
  const numberIndex = process.argv.indexOf("--number");
  if (numberIndex !== -1) {
    const input = process.argv[numberIndex + 1] ?? "";
    const phone = normalizeCanadianNumber(input);
    if (!phone.ok) {
      console.error(`${input || "(no number given)"}: ${phone.reason}`);
      process.exit(1);
    }

    const url = `${LOOKUP_URL}/${encodeURIComponent(phone.e164)}?type=carrier`;
    console.log(`GET ${url}\n`);
    const response = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
    const body = await response.json();
    console.log(`HTTP ${response.status}`);
    console.log(JSON.stringify(body, null, 2));

    const result = readLookup(body);
    console.log(`\nReads as: ${result.lineType}`);
    console.log(`  raw:     ${result.raw ?? "(none)"}`);
    console.log(`  carrier: ${result.carrier ?? "(none)"}`);
    if (result.lineType === "unknown") {
      console.log(
        "\nUnknown means the response didn't carry a line type this script recognizes.\n" +
          "Check portability.line_type and carrier.type above: if they're null, the query\n" +
          "parameter needs to be type[]=carrier instead of type=carrier; if they hold a\n" +
          "spelling or numeric code, add it to SPELLINGS in scripts/lib/line-type.ts.",
      );
    }
    return;
  }

  const dryRun = process.argv.includes("--dry-run");
  const recheck = process.argv.includes("--recheck");
  const skipConfirm = process.argv.includes("--yes");
  const concurrency = flagValue("concurrency", DEFAULT_CONCURRENCY);
  const limit = flagValue("limit", Number.POSITIVE_INFINITY);
  const [campaignSlug] = scriptArgs();

  if (process.argv.includes("--help")) {
    console.log(USAGE);
    return;
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let campaignId: string | null = null;
  if (campaignSlug) {
    const { data, error } = await admin
      .from("campaigns")
      .select("id")
      .eq("slug", campaignSlug)
      .maybeSingle();
    if (error) {
      console.error(`Failed to look up campaign "${campaignSlug}": ${error.message}`);
      process.exit(1);
    }
    if (!data) {
      console.error(`No campaign found with slug "${campaignSlug}".`);
      process.exit(1);
    }
    campaignId = data.id;
  }

  const contacts = await fetchPendingContacts(admin, campaignId, recheck);
  const groups = groupByNumber(contacts);
  let numbers = [...groups.keys()];
  if (numbers.length > limit) numbers = numbers.slice(0, limit);

  const scope = campaignSlug ? `campaign "${campaignSlug}"` : "all campaigns";
  console.log(
    `${contacts.length} contact(s) ${recheck ? "in" : "unchecked in"} ${scope}, ` +
      `${groups.size} distinct number(s)${numbers.length !== groups.size ? `, --limit ${numbers.length}` : ""}.`,
  );
  console.log(`Estimated cost: ${estimateCostUsd(numbers.length)} at Telnyx LRN rates.`);

  if (numbers.length === 0) {
    console.log("Nothing to look up.");
    return;
  }
  if (dryRun) {
    console.log("--dry-run: no lookups made.");
    return;
  }
  if (!skipConfirm && !(await confirm(`Run ${numbers.length} paid lookup(s)?`))) {
    console.log("Cancelled.");
    return;
  }

  const tally: Record<LineType | "deferred", number> = {
    mobile: 0,
    landline: 0,
    voip: 0,
    tollfree: 0,
    unknown: 0,
    deferred: 0,
  };
  let done = 0;

  await runPool(numbers, concurrency, async (e164) => {
    let result: LookupResult | null;
    try {
      result = await lookupNumber(e164, apiKey);
    } catch (error) {
      if (error instanceof TransientError) {
        // Left unchecked on purpose so the next run retries it.
        tally.deferred += 1;
        done += 1;
        return;
      }
      throw error;
    }

    const { error } = await admin
      .from("contacts")
      .update({
        line_type: result?.lineType ?? "unknown",
        line_type_raw: result?.raw ?? null,
        line_type_carrier: result?.carrier ?? null,
        line_type_checked_at: new Date().toISOString(),
      })
      .in("id", groups.get(e164) ?? []);

    if (error) {
      console.warn(`${e164}: looked up but not saved — ${error.message}`);
      tally.deferred += 1;
    } else {
      tally[result?.lineType ?? "unknown"] += 1;
    }

    done += 1;
    if (done % 250 === 0) console.log(`  ${done}/${numbers.length}`);
  });

  console.log(
    `\nDone. mobile ${tally.mobile}, landline ${tally.landline}, voip ${tally.voip}, ` +
      `toll-free ${tally.tollfree}, unknown ${tally.unknown}, deferred ${tally.deferred}.`,
  );
  if (tally.deferred > 0) {
    console.log("Deferred numbers were left unchecked — re-run to retry just those.");
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
