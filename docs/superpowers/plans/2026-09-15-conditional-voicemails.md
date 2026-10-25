# Conditional Voicemails Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let a campaign hold several voicemail recordings, each with one condition over the contact's imported fields, and pick the matching recording server-side when a volunteer drops a voicemail.

**Architecture:** A new `campaign_voicemails` table stores an ordered list of recordings per campaign, each with an inline condition (`match_field` / `match_operator` / `match_values`) and an explicitly stored `object_path`. A pure `selectVoicemail()` function picks the first matching row, falling back to the campaign's single default row. The drop route feeds it the contact already attached to the call session, so no new Qomon call and no client change are needed.

**Tech Stack:** Next.js App Router (server routes + React Server Components), Supabase (Postgres + Storage, accessed with the service-role key), Twilio Voice, Vitest + Testing Library, `tsx` scripts.

**Spec:** `docs/superpowers/specs/2026-09-15-conditional-voicemails-design.md`

## Global Constraints

These apply to every task. Values are copied verbatim from the spec.

- **Field whitelist is exactly** `member_status`, `preferred_language`, `tags`. No `province`, `riding`, or `total_donations` in v1 — not in the check constraint, not in the admin picker.
- **Operators are exactly** `in` and `not_in`.
- **A NULL contact value never satisfies any condition** — not `in`, and *not* `not_in`. Unknown values always fall through to the default.
- **`tags` is `text[] not null default '{}'`.** `in` means "has at least one of these"; `not_in` means "has none of these". An empty array is a real value and **does** match `not_in`.
- **`preferred_language` is normalised on both sides**: lowercase and trim; a value starting with `en` becomes `en`; one starting with `fr` becomes `fr`; anything else stays the lowercased value. No other field is normalised beyond trim + case folding.
- **One condition per recording.** `match_values` covers OR-within-a-field. No AND across fields.
- **At most one default row per campaign** (`match_field is null`). Zero is legal and means "no voicemail configured".
- **The invariant: a campaign has either zero recordings, or exactly one default plus any number of rules — never rules without a default.** Creating a rule requires an existing default; deleting the default is refused while any other row exists; converting the default into a rule is always refused. Deleting the sole default stays allowed, since that returns the campaign to the legal zero state.
- **`object_path` is stored, never derived.** Seeded rows keep the legacy `${campaignId}.mp3`; new rows get `${campaignId}/${voicemailId}.mp3`.
- **Run `npm run lint` and `npm run typecheck` before every commit.** Lint runs with `--max-warnings=0`.
- Tests are Vitest (`npm test`), jsdom environment, `@/` aliases `./src`.

---

### Task 1: Schema migration and SQL helpers

Creates the table, its constraints, the seed, and two `security definer` functions the later tasks call.

**Files:**
- Create: `supabase/migrations/20260915000000_add_campaign_voicemails.sql`

**Interfaces:**
- Consumes: nothing.
- Produces: table `public.campaign_voicemails`; RPC `public.move_campaign_voicemail(p_id uuid, p_direction text) returns void`; RPC `public.campaign_contact_field_values(p_campaign_id uuid, p_field text) returns setof text`.

- [ ] **Step 1: Write the migration**

```sql
-- Conditional voicemails: a campaign holds an ordered list of recordings,
-- each with one condition over the contact's own imported fields. The
-- previous model derived a single object path per campaign
-- (`${campaignId}.mp3`), which left nowhere to hang a second recording.

create table public.campaign_voicemails (
  id             uuid primary key default gen_random_uuid(),
  campaign_id    uuid not null references public.campaigns(id) on delete cascade,
  label          text not null,
  object_path    text not null,
  position       integer not null,
  match_field    text,
  match_operator text,
  match_values   text[],
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),

  constraint campaign_voicemails_label_not_blank
    check (length(btrim(label)) > 0),

  -- A row is either a complete rule or the catch-all default. Never half a rule.
  constraint campaign_voicemails_rule_complete check (
    (match_field is null and match_operator is null and match_values is null)
    or (match_field is not null and match_operator is not null
        and match_values is not null and cardinality(match_values) > 0)
  ),

  constraint campaign_voicemails_field_allowed check (
    match_field is null
    or match_field in ('member_status', 'preferred_language', 'tags')
  ),

  constraint campaign_voicemails_operator_allowed check (
    match_operator is null or match_operator in ('in', 'not_in')
  ),

  -- Deferrable so the admin reorder can swap two rows' positions inside one
  -- transaction without tripping the constraint mid-statement.
  constraint campaign_voicemails_position_key
    unique (campaign_id, position) deferrable initially deferred
);

-- At most one default per campaign. Zero is legal and means "this campaign
-- has no voicemail configured", which is a new campaign's starting state.
create unique index campaign_voicemails_one_default_idx
  on public.campaign_voicemails (campaign_id)
  where match_field is null;

create trigger campaign_voicemails_set_updated_at
before update on public.campaign_voicemails
for each row execute function public.set_updated_at();

alter table public.campaign_voicemails enable row level security;
revoke all on table public.campaign_voicemails from anon, authenticated;

-- Every existing campaign's current recording becomes its default. Seeding is
-- unconditional: SQL cannot see Storage, so a campaign that never uploaded an
-- MP3 gets a row pointing at an empty path. listCampaignVoicemails reports it
-- as "no MP3 uploaded" and a drop against it refuses -- exactly today's
-- behaviour for that campaign.
insert into public.campaign_voicemails (campaign_id, label, object_path, position)
select id, 'Default', id::text || '.mp3', 0 from public.campaigns;

-- Reordering is inherently a two-row swap, and both UPDATEs must land in one
-- transaction for the deferred unique constraint to hold. Only conditional
-- rows participate: the default's position carries no meaning for selection
-- and the admin UI always renders it last.
create or replace function public.move_campaign_voicemail(
  p_id uuid,
  p_direction text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_campaign uuid;
  v_position integer;
  v_other_id uuid;
  v_other_position integer;
begin
  select campaign_id into v_campaign
  from public.campaign_voicemails
  where id = p_id and match_field is not null;

  if v_campaign is null then
    raise exception using errcode = 'P0001', message = 'VOICEMAIL_NOT_MOVABLE';
  end if;

  -- The reads below feed a two-row swap, so without a lock two concurrent
  -- moves on the same campaign can read pre-swap state and race on the
  -- UPDATEs -- a lost update, or a unique_violation from the deferred
  -- constraint at commit. Same guard reserve_call_session already uses.
  perform pg_advisory_xact_lock(hashtext('campaign-voicemail-order-' || v_campaign::text));

  -- Read position under the lock. campaign_id never changes, so reading it
  -- above is safe; position is volatile, and reading it above would mean
  -- acting on a stale value after blocking here -- which is the exact race
  -- this lock exists to close.
  select position into v_position
  from public.campaign_voicemails
  where id = p_id;

  if p_direction = 'up' then
    select id, position into v_other_id, v_other_position
    from public.campaign_voicemails
    where campaign_id = v_campaign and match_field is not null and position < v_position
    order by position desc
    limit 1;
  elsif p_direction = 'down' then
    select id, position into v_other_id, v_other_position
    from public.campaign_voicemails
    where campaign_id = v_campaign and match_field is not null and position > v_position
    order by position asc
    limit 1;
  else
    raise exception using errcode = 'P0001', message = 'INVALID_DIRECTION';
  end if;

  -- Already at the end of the list: a no-op, not an error.
  if v_other_id is null then
    return;
  end if;

  update public.campaign_voicemails
  set position = v_other_position, updated_at = now()
  where id = p_id;

  update public.campaign_voicemails
  set position = v_position, updated_at = now()
  where id = v_other_id;
end;
$$;

revoke all on function public.move_campaign_voicemail(uuid, text) from public;
grant execute on function public.move_campaign_voicemail(uuid, text) to service_role;

-- The admin UI builds rules from checkboxes of values that actually exist in
-- the campaign's contacts, which is what removes the
-- typo-that-silently-never-matches failure mode. PostgREST cannot express
-- DISTINCT or unnest, so this is an RPC.
create or replace function public.campaign_contact_field_values(
  p_campaign_id uuid,
  p_field text
)
returns setof text
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_field = 'member_status' then
    return query
      select distinct c.member_status
      from public.contacts c
      where c.campaign_id = p_campaign_id and c.member_status is not null
      order by 1;
  elsif p_field = 'preferred_language' then
    return query
      select distinct c.preferred_language
      from public.contacts c
      where c.campaign_id = p_campaign_id and c.preferred_language is not null
      order by 1;
  elsif p_field = 'tags' then
    return query
      select distinct t
      from public.contacts c, unnest(c.tags) as t
      where c.campaign_id = p_campaign_id
      order by 1;
  else
    raise exception using errcode = 'P0001', message = 'INVALID_FIELD';
  end if;
end;
$$;

revoke all on function public.campaign_contact_field_values(uuid, text) from public;
grant execute on function public.campaign_contact_field_values(uuid, text) to service_role;
```

- [ ] **Step 2: Apply the migration**

Run: `npm run migrate`
Expected: the runner reports `20260915000000_add_campaign_voicemails.sql` applied, with no error.

- [ ] **Step 3: Verify the seed and the one-default constraint by hand**

Run this against the same database the migration just touched (a `psql` session, or the Supabase SQL editor):

```sql
-- Every campaign got exactly one default row pointing at its legacy path.
select c.name, v.label, v.object_path, v.position, v.match_field
from public.campaigns c
join public.campaign_voicemails v on v.campaign_id = c.id
order by c.name;

-- A second default for the same campaign must be rejected.
insert into public.campaign_voicemails (campaign_id, label, object_path, position)
select id, 'Second default', 'nope.mp3', 99 from public.campaigns limit 1;
```

Expected: the select returns one row per campaign with `object_path` equal to `<campaign uuid>.mp3` and `match_field` null; the insert fails with a unique-violation on `campaign_voicemails_one_default_idx`.

- [ ] **Step 4: Commit**

```bash
git add supabase/migrations/20260915000000_add_campaign_voicemails.sql
git commit -m "feat: add campaign_voicemails table and SQL helpers"
```

---

### Task 2: Pure voicemail selection

The matching rules live here, with no I/O, so they carry the bulk of the test coverage.

**Files:**
- Create: `src/lib/campaigns/voicemail-rules.ts`
- Test: `src/test/voicemail-rules.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `VOICEMAIL_MATCH_FIELDS: readonly ["member_status", "preferred_language", "tags"]`
  - `type VoicemailMatchField = "member_status" | "preferred_language" | "tags"`
  - `VOICEMAIL_MATCH_OPERATORS: readonly ["in", "not_in"]`
  - `type VoicemailMatchOperator = "in" | "not_in"`
  - `interface CampaignVoicemail { id, campaignId, label, objectPath, position, matchField, matchOperator, matchValues }`
  - `interface VoicemailMatchContext { memberStatus: string | null; preferredLanguage: string | null; tags: string[] }`
  - `normalizeLanguage(value: string): string`
  - `matchesCondition(contact: VoicemailMatchContext, voicemail: CampaignVoicemail): boolean`
  - `selectVoicemail(contact: VoicemailMatchContext, voicemails: readonly CampaignVoicemail[]): CampaignVoicemail | null`
  - `isVoicemailMatchField(value: string): value is VoicemailMatchField`
  - `isVoicemailMatchOperator(value: string): value is VoicemailMatchOperator`

- [ ] **Step 1: Write the failing test**

Create `src/test/voicemail-rules.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import {
  matchesCondition,
  normalizeLanguage,
  selectVoicemail,
  type CampaignVoicemail,
  type VoicemailMatchContext,
} from "@/lib/campaigns/voicemail-rules";

const campaignId = "11111111-1111-4111-8111-111111111111";

function voicemail(overrides: Partial<CampaignVoicemail> = {}): CampaignVoicemail {
  return {
    id: "vm-1",
    campaignId,
    label: "Members",
    objectPath: `${campaignId}/vm-1.mp3`,
    position: 1,
    matchField: "member_status",
    matchOperator: "in",
    matchValues: ["Current (Voting)", "Current (Non-Voting)", "New (Non-Voting)"],
    ...overrides,
  };
}

function defaultVoicemail(overrides: Partial<CampaignVoicemail> = {}): CampaignVoicemail {
  return voicemail({
    id: "vm-default",
    label: "Default",
    objectPath: `${campaignId}.mp3`,
    position: 0,
    matchField: null,
    matchOperator: null,
    matchValues: null,
    ...overrides,
  });
}

function contact(overrides: Partial<VoicemailMatchContext> = {}): VoicemailMatchContext {
  return { memberStatus: "Current (Voting)", preferredLanguage: "en_US", tags: [], ...overrides };
}

describe("normalizeLanguage", () => {
  it("collapses every observed English spelling to en", () => {
    expect(normalizeLanguage("en_US")).toBe("en");
    expect(normalizeLanguage("en_CA")).toBe("en");
    expect(normalizeLanguage("English")).toBe("en");
  });

  it("collapses French to fr and leaves anything else lowercased", () => {
    expect(normalizeLanguage("fr_CA")).toBe("fr");
    expect(normalizeLanguage(" Español ")).toBe("español");
  });
});

describe("matchesCondition", () => {
  it("matches a member status listed in the rule", () => {
    expect(matchesCondition(contact({ memberStatus: "New (Non-Voting)" }), voicemail())).toBe(true);
  });

  it("does not match a member status outside the rule", () => {
    expect(matchesCondition(contact({ memberStatus: "Expired (Non-Voting)" }), voicemail())).toBe(false);
  });

  it("ignores case and surrounding whitespace on scalar fields", () => {
    expect(matchesCondition(contact({ memberStatus: "  current (voting)  " }), voicemail())).toBe(true);
  });

  it("never matches a null contact value, for in or for not_in", () => {
    const nullStatus = contact({ memberStatus: null });
    expect(matchesCondition(nullStatus, voicemail({ matchOperator: "in" }))).toBe(false);
    expect(matchesCondition(nullStatus, voicemail({ matchOperator: "not_in" }))).toBe(false);
  });

  it("treats tags in as has-any-of", () => {
    const rule = voicemail({ matchField: "tags", matchOperator: "in", matchValues: ["youth", "volunteer signup"] });
    expect(matchesCondition(contact({ tags: ["green party member", "youth"] }), rule)).toBe(true);
    expect(matchesCondition(contact({ tags: ["green party member"] }), rule)).toBe(false);
  });

  it("treats tags not_in as has-none-of, and an empty tag list matches", () => {
    const rule = voicemail({ matchField: "tags", matchOperator: "not_in", matchValues: ["youth"] });
    expect(matchesCondition(contact({ tags: [] }), rule)).toBe(true);
    expect(matchesCondition(contact({ tags: ["youth"] }), rule)).toBe(false);
  });

  it("normalises language on both sides of the comparison", () => {
    const rule = voicemail({ matchField: "preferred_language", matchOperator: "in", matchValues: ["en"] });
    expect(matchesCondition(contact({ preferredLanguage: "en_CA" }), rule)).toBe(true);
    expect(matchesCondition(contact({ preferredLanguage: "English" }), rule)).toBe(true);
    expect(matchesCondition(contact({ preferredLanguage: "fr_CA" }), rule)).toBe(false);

    const storedAsLocale = voicemail({
      matchField: "preferred_language",
      matchOperator: "in",
      matchValues: ["en_US"],
    });
    expect(matchesCondition(contact({ preferredLanguage: "en_CA" }), storedAsLocale)).toBe(true);
  });
});

describe("selectVoicemail", () => {
  it("returns the first matching rule by position", () => {
    const first = voicemail({ id: "vm-first", position: 1 });
    const second = voicemail({ id: "vm-second", position: 2 });
    expect(selectVoicemail(contact(), [second, first])?.id).toBe("vm-first");
  });

  it("falls through to the default when no rule matches", () => {
    const result = selectVoicemail(contact({ memberStatus: "Expired (Non-Voting)" }), [
      voicemail(),
      defaultVoicemail(),
    ]);
    expect(result?.id).toBe("vm-default");
  });

  it("sends a contact with no member status to the default", () => {
    const result = selectVoicemail(contact({ memberStatus: null }), [voicemail(), defaultVoicemail()]);
    expect(result?.id).toBe("vm-default");
  });

  it("returns null when nothing matches and there is no default", () => {
    expect(selectVoicemail(contact({ memberStatus: "Expired (Non-Voting)" }), [voicemail()])).toBeNull();
  });

  it("returns null for an empty list", () => {
    expect(selectVoicemail(contact(), [])).toBeNull();
  });

  it("ignores the default's position when picking a rule", () => {
    const result = selectVoicemail(contact(), [defaultVoicemail({ position: 9 }), voicemail({ position: 1 })]);
    expect(result?.id).toBe("vm-1");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/test/voicemail-rules.test.ts`
Expected: FAIL — cannot resolve `@/lib/campaigns/voicemail-rules`.

- [ ] **Step 3: Write the implementation**

Create `src/lib/campaigns/voicemail-rules.ts`:

```ts
export const VOICEMAIL_MATCH_FIELDS = ["member_status", "preferred_language", "tags"] as const;
export type VoicemailMatchField = (typeof VOICEMAIL_MATCH_FIELDS)[number];

export const VOICEMAIL_MATCH_OPERATORS = ["in", "not_in"] as const;
export type VoicemailMatchOperator = (typeof VOICEMAIL_MATCH_OPERATORS)[number];

export function isVoicemailMatchField(value: string): value is VoicemailMatchField {
  return (VOICEMAIL_MATCH_FIELDS as readonly string[]).includes(value);
}

export function isVoicemailMatchOperator(value: string): value is VoicemailMatchOperator {
  return (VOICEMAIL_MATCH_OPERATORS as readonly string[]).includes(value);
}

export interface CampaignVoicemail {
  id: string;
  campaignId: string;
  label: string;
  objectPath: string;
  position: number;
  matchField: VoicemailMatchField | null;
  matchOperator: VoicemailMatchOperator | null;
  matchValues: string[] | null;
}

// Deliberately the three matchable fields and nothing else, so selection can
// never grow a dependency on the full Contact -- and on its phone number,
// which must not spread past the repository.
export interface VoicemailMatchContext {
  memberStatus: string | null;
  preferredLanguage: string | null;
  tags: string[];
}

function fold(value: string): string {
  return value.trim().toLowerCase();
}

// The imported data is inconsistent -- en_US (93.0%), fr_CA (2.9%), en_CA
// (1.3%), and a stray "English" -- so both the contact's value and the rule's
// values collapse to a language prefix before they are compared.
export function normalizeLanguage(value: string): string {
  const folded = fold(value);
  if (folded.startsWith("en")) return "en";
  if (folded.startsWith("fr")) return "fr";
  return folded;
}

function normalizeFor(field: VoicemailMatchField, value: string): string {
  return field === "preferred_language" ? normalizeLanguage(value) : fold(value);
}

// Returns null for "unknown", which never satisfies any condition. tags is
// never null; an empty array is a real value meaning "has no tags".
function contactValues(field: VoicemailMatchField, contact: VoicemailMatchContext): string[] | null {
  switch (field) {
    case "member_status":
      return contact.memberStatus === null ? null : [contact.memberStatus];
    case "preferred_language":
      return contact.preferredLanguage === null ? null : [contact.preferredLanguage];
    case "tags":
      return contact.tags;
  }
}

export function matchesCondition(
  contact: VoicemailMatchContext,
  voicemail: CampaignVoicemail,
): boolean {
  const { matchField, matchOperator, matchValues } = voicemail;
  if (!matchField || !matchOperator || !matchValues) return false;

  const actual = contactValues(matchField, contact);
  // Asymmetric on purpose: an unknown value is never swept into a not_in
  // bucket by accident. The safe destination for it is always the default.
  if (actual === null) return false;

  const wanted = new Set(matchValues.map((value) => normalizeFor(matchField, value)));
  const overlaps = actual.some((value) => wanted.has(normalizeFor(matchField, value)));
  return matchOperator === "in" ? overlaps : !overlaps;
}

export function selectVoicemail(
  contact: VoicemailMatchContext,
  voicemails: readonly CampaignVoicemail[],
): CampaignVoicemail | null {
  const ordered = [...voicemails].sort((a, b) => a.position - b.position);

  for (const candidate of ordered) {
    if (candidate.matchField === null) continue;
    if (matchesCondition(contact, candidate)) return candidate;
  }

  return ordered.find((candidate) => candidate.matchField === null) || null;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/test/voicemail-rules.test.ts`
Expected: PASS, all tests green.

- [ ] **Step 5: Lint, typecheck, and commit**

```bash
npm run lint && npm run typecheck
git add src/lib/campaigns/voicemail-rules.ts src/test/voicemail-rules.test.ts
git commit -m "feat: add pure voicemail selection rules"
```

---

### Task 3: Storage module takes explicit object paths

`voicemail.ts` currently derives one path per campaign. It becomes a set of path-addressed helpers.

**Files:**
- Modify: `src/lib/campaigns/voicemail.ts` (replace entire contents)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `newVoicemailObjectPath(campaignId: string, voicemailId: string): string`
  - `legacyVoicemailObjectPath(campaignId: string): string`
  - `createVoicemailSignedUrl(objectPath: string): Promise<string | null>`
  - `uploadVoicemailObject(objectPath: string, file: Blob): Promise<void>`
  - `deleteVoicemailObject(objectPath: string): Promise<void>`
  - `listExistingVoicemailObjects(campaignId: string): Promise<Set<string>>`
- Removes: `voicemailObjectPath`, `hasCampaignVoicemail`, `createCampaignVoicemailSignedUrl`, `uploadCampaignVoicemail`. Tasks 7, 8, and 9 update every caller.

- [ ] **Step 1: Replace the module**

Replace the whole of `src/lib/campaigns/voicemail.ts` with:

```ts
import { getServerConfig } from "@/lib/config";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

// Recordings created from here on are namespaced under the campaign. The
// object keys on the RECORDING's id, never on a condition: the MP3 is the
// durable artifact and conditions are metadata that gets edited, so keying
// on a condition would orphan the audio on every rule edit.
export function newVoicemailObjectPath(campaignId: string, voicemailId: string): string {
  return `${campaignId}/${voicemailId}.mp3`;
}

// What every campaign's recording was called before conditional voicemails.
// Rows seeded by the migration keep this path, so no storage object moves.
export function legacyVoicemailObjectPath(campaignId: string): string {
  return `${campaignId}.mp3`;
}

export async function createVoicemailSignedUrl(objectPath: string): Promise<string | null> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const { data, error } = await supabase.storage.from(voicemailBucket).createSignedUrl(objectPath, 600);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

export async function uploadVoicemailObject(objectPath: string, file: Blob): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const { error } = await supabase.storage
    .from(voicemailBucket)
    .upload(objectPath, file, { contentType: "audio/mpeg", upsert: true });
  if (error) throw new Error(`Failed to upload voicemail: ${error.message}`);
}

export async function deleteVoicemailObject(objectPath: string): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const { error } = await supabase.storage.from(voicemailBucket).remove([objectPath]);
  if (error) throw new Error(`Failed to delete voicemail: ${error.message}`);
}

// Which of this campaign's recordings actually have an MP3 behind them. Rows
// are seeded unconditionally by the migration, so a campaign that never
// uploaded one has a row pointing at nothing -- the admin page uses this to
// say so. Two reads: the campaign's own folder, plus the legacy root object.
export async function listExistingVoicemailObjects(campaignId: string): Promise<Set<string>> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const present = new Set<string>();

  const { data: folder } = await supabase.storage.from(voicemailBucket).list(campaignId);
  for (const file of folder || []) {
    present.add(`${campaignId}/${file.name}`);
  }

  const legacy = legacyVoicemailObjectPath(campaignId);
  const { data: root } = await supabase.storage.from(voicemailBucket).list("", { search: legacy });
  if ((root || []).some((file) => file.name === legacy)) {
    present.add(legacy);
  }

  return present;
}
```

- [ ] **Step 2: Confirm the expected breakage**

Run: `npm run typecheck`
Expected: FAIL, with errors only in the three known callers —
`src/app/api/calls/[id]/voicemail/route.ts` (`createCampaignVoicemailSignedUrl`),
`src/app/api/admin/campaigns/[id]/voicemail/route.ts` (`uploadCampaignVoicemail`),
and `src/app/admin/campaigns/[id]/page.tsx` (`hasCampaignVoicemail`).
These are repaired in Tasks 7, 8, and 9. Do not fix them here.

- [ ] **Step 3: Commit**

Committing a red typecheck is deliberate here — the module boundary changes in one commit and its callers follow. Do not run `npm run typecheck` as a gate on this commit.

```bash
git add src/lib/campaigns/voicemail.ts
git commit -m "refactor: address voicemail storage by object path"
```

---

### Task 4: Voicemail row repository and service

Row CRUD plus the two guardrails that keep a campaign from ending up with no destination for unmatched contacts.

**Files:**
- Create: `src/lib/campaigns/voicemail-repository.ts`
- Create: `src/lib/campaigns/voicemail-service.ts`
- Test: `src/test/voicemail-service.test.ts`

**Interfaces:**
- Consumes: `CampaignVoicemail`, `VoicemailMatchField`, `VoicemailMatchOperator` from Task 2; `newVoicemailObjectPath`, `deleteVoicemailObject`, `uploadVoicemailObject` from Task 3.
- Produces:
  - `interface CampaignVoicemailRepository` with `listByCampaign`, `findById`, `create`, `updateCondition`, `updateLabel`, `remove`, `move`, `nextPosition`, `listFieldValues`
  - `class SupabaseCampaignVoicemailRepository implements CampaignVoicemailRepository`
  - `VoicemailServiceError` with codes `VOICEMAIL_NOT_FOUND` | `DEFAULT_REQUIRED` | `DEFAULT_EXISTS` | `INVALID_CONDITION`
  - `createVoicemail(input: CreateVoicemailInput, repository): Promise<CampaignVoicemail>`
  - `deleteVoicemail(id: string, repository): Promise<CampaignVoicemail>` — returns the deleted row so the caller can remove its storage object
  - `updateVoicemailCondition(id: string, condition, repository): Promise<void>`

- [ ] **Step 1: Write the failing test**

Create `src/test/voicemail-service.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import type { CampaignVoicemail } from "@/lib/campaigns/voicemail-rules";
import {
  createVoicemail,
  deleteVoicemail,
  updateVoicemailCondition,
  VoicemailServiceError,
  type CampaignVoicemailRepository,
} from "@/lib/campaigns/voicemail-service";

const campaignId = "11111111-1111-4111-8111-111111111111";

class MemoryRepository implements CampaignVoicemailRepository {
  rows: CampaignVoicemail[] = [];
  removed: string[] = [];
  conditions: Array<{ id: string } & Pick<
    CampaignVoicemail,
    "matchField" | "matchOperator" | "matchValues"
  >> = [];

  async listByCampaign(id: string) {
    return this.rows.filter((row) => row.campaignId === id).sort((a, b) => a.position - b.position);
  }
  async findById(id: string) {
    return this.rows.find((row) => row.id === id) || null;
  }
  async create(input: Omit<CampaignVoicemail, "id">) {
    const row = { ...input, id: `vm-${this.rows.length + 1}` };
    this.rows.push(row);
    return row;
  }
  async updateCondition(
    id: string,
    condition: Pick<CampaignVoicemail, "matchField" | "matchOperator" | "matchValues">,
  ) {
    this.conditions.push({ id, ...condition });
  }
  async updateLabel() {}
  async remove(id: string) {
    this.removed.push(id);
    this.rows = this.rows.filter((row) => row.id !== id);
  }
  async move() {}
  async nextPosition(id: string) {
    const rows = this.rows.filter((row) => row.campaignId === id);
    return rows.length ? Math.max(...rows.map((row) => row.position)) + 1 : 0;
  }
  async listFieldValues() {
    return ["Current (Voting)", "Expired (Non-Voting)"];
  }
}

function defaultRow(): CampaignVoicemail {
  return {
    id: "vm-default",
    campaignId,
    label: "Default",
    objectPath: `${campaignId}.mp3`,
    position: 0,
    matchField: null,
    matchOperator: null,
    matchValues: null,
  };
}

describe("createVoicemail", () => {
  it("rejects a second default for the same campaign", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow());

    await expect(
      createVoicemail(
        { campaignId, label: "Another default", matchField: null, matchOperator: null, matchValues: null },
        repository,
      ),
    ).rejects.toMatchObject({ code: "DEFAULT_EXISTS" });
  });

  it("rejects a rule with no values", async () => {
    const repository = new MemoryRepository();

    await expect(
      createVoicemail(
        { campaignId, label: "Members", matchField: "member_status", matchOperator: "in", matchValues: [] },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONDITION" });
  });

  it("appends a conditional recording after the existing rows", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow());

    const created = await createVoicemail(
      {
        campaignId,
        label: "Members",
        matchField: "member_status",
        matchOperator: "in",
        matchValues: ["Current (Voting)"],
      },
      repository,
    );

    expect(created.position).toBe(1);
    expect(created.objectPath).toBe(`${campaignId}/${created.id}.mp3`);
  });
});

describe("deleteVoicemail", () => {
  it("refuses to delete the default while a conditional recording exists", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow(), {
      ...defaultRow(),
      id: "vm-1",
      position: 1,
      matchField: "member_status",
      matchOperator: "in",
      matchValues: ["Current (Voting)"],
    });

    await expect(deleteVoicemail("vm-default", repository)).rejects.toMatchObject({
      code: "DEFAULT_REQUIRED",
    });
  });

  it("allows deleting the default when it is the last recording", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow());

    await deleteVoicemail("vm-default", repository);

    expect(repository.removed).toEqual(["vm-default"]);
  });

  it("throws when the recording does not exist", async () => {
    const repository = new MemoryRepository();
    await expect(deleteVoicemail("missing", repository)).rejects.toBeInstanceOf(VoicemailServiceError);
  });
});

describe("updateVoicemailCondition", () => {
  function ruleRow(): CampaignVoicemail {
    return {
      id: "vm-1",
      campaignId,
      label: "Members",
      objectPath: `${campaignId}/vm-1.mp3`,
      position: 1,
      matchField: "member_status",
      matchOperator: "in",
      matchValues: ["Current (Voting)"],
    };
  }

  it("narrows an existing rule in place", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow(), ruleRow());

    await updateVoicemailCondition(
      "vm-1",
      {
        matchField: "member_status",
        matchOperator: "not_in",
        matchValues: ["Expired (Non-Voting)"],
      },
      repository,
    );

    expect(repository.conditions).toEqual([
      {
        id: "vm-1",
        matchField: "member_status",
        matchOperator: "not_in",
        matchValues: ["Expired (Non-Voting)"],
      },
    ]);
  });

  it("refuses to turn a rule into a second default", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow(), ruleRow());

    await expect(
      updateVoicemailCondition(
        "vm-1",
        { matchField: null, matchOperator: null, matchValues: null },
        repository,
      ),
    ).rejects.toMatchObject({ code: "DEFAULT_EXISTS" });
  });

  it("refuses to turn the only default into a rule while others exist", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow(), ruleRow());

    await expect(
      updateVoicemailCondition(
        "vm-default",
        { matchField: "tags", matchOperator: "in", matchValues: ["youth"] },
        repository,
      ),
    ).rejects.toMatchObject({ code: "DEFAULT_REQUIRED" });
  });

  it("rejects a rule with no values", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow(), ruleRow());

    await expect(
      updateVoicemailCondition(
        "vm-1",
        { matchField: "member_status", matchOperator: "in", matchValues: [] },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONDITION" });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/test/voicemail-service.test.ts`
Expected: FAIL — cannot resolve `@/lib/campaigns/voicemail-service`.

- [ ] **Step 3: Write the service**

Create `src/lib/campaigns/voicemail-service.ts`:

```ts
import type {
  CampaignVoicemail,
  VoicemailMatchField,
  VoicemailMatchOperator,
} from "@/lib/campaigns/voicemail-rules";

export interface CampaignVoicemailRepository {
  listByCampaign(campaignId: string): Promise<CampaignVoicemail[]>;
  findById(id: string): Promise<CampaignVoicemail | null>;
  create(input: Omit<CampaignVoicemail, "id">): Promise<CampaignVoicemail>;
  updateCondition(
    id: string,
    condition: {
      matchField: VoicemailMatchField | null;
      matchOperator: VoicemailMatchOperator | null;
      matchValues: string[] | null;
    },
  ): Promise<void>;
  updateLabel(id: string, label: string): Promise<void>;
  remove(id: string): Promise<void>;
  move(id: string, direction: "up" | "down"): Promise<void>;
  nextPosition(campaignId: string): Promise<number>;
  listFieldValues(campaignId: string, field: VoicemailMatchField): Promise<string[]>;
}

export type VoicemailServiceErrorCode =
  | "VOICEMAIL_NOT_FOUND"
  | "DEFAULT_REQUIRED"
  | "DEFAULT_EXISTS"
  | "INVALID_CONDITION";

export class VoicemailServiceError extends Error {
  constructor(
    public readonly code: VoicemailServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "VoicemailServiceError";
  }
}

export interface CreateVoicemailInput {
  campaignId: string;
  label: string;
  matchField: VoicemailMatchField | null;
  matchOperator: VoicemailMatchOperator | null;
  matchValues: string[] | null;
}

function assertConditionShape(input: CreateVoicemailInput) {
  const isDefault = input.matchField === null;
  if (isDefault) {
    if (input.matchOperator !== null || input.matchValues !== null) {
      throw new VoicemailServiceError(
        "INVALID_CONDITION",
        "The default recording cannot carry a condition.",
      );
    }
    return;
  }
  if (!input.matchOperator || !input.matchValues || input.matchValues.length === 0) {
    throw new VoicemailServiceError("INVALID_CONDITION", "Choose at least one value for this rule.");
  }
}

export async function createVoicemail(
  input: CreateVoicemailInput,
  repository: CampaignVoicemailRepository,
): Promise<CampaignVoicemail> {
  assertConditionShape(input);

  if (input.matchField === null) {
    const existing = await repository.listByCampaign(input.campaignId);
    if (existing.some((row) => row.matchField === null)) {
      throw new VoicemailServiceError(
        "DEFAULT_EXISTS",
        "This campaign already has a default recording.",
      );
    }
  }

  const position = await repository.nextPosition(input.campaignId);
  // objectPath is left empty here: it has to embed the row's own id, so the
  // repository generates the id and fills the path in one insert.
  return repository.create({
    campaignId: input.campaignId,
    label: input.label.trim(),
    objectPath: "",
    position,
    matchField: input.matchField,
    matchOperator: input.matchOperator,
    matchValues: input.matchValues,
  });
}

export async function deleteVoicemail(
  id: string,
  repository: CampaignVoicemailRepository,
): Promise<CampaignVoicemail> {
  const target = await repository.findById(id);
  if (!target) {
    throw new VoicemailServiceError("VOICEMAIL_NOT_FOUND", "That recording could not be found.");
  }

  if (target.matchField === null) {
    const siblings = await repository.listByCampaign(target.campaignId);
    // The default is where every unmatched contact lands. Removing it while
    // rules exist would leave those contacts with no recording at all.
    if (siblings.some((row) => row.id !== id)) {
      throw new VoicemailServiceError(
        "DEFAULT_REQUIRED",
        "Delete the conditional recordings first — the default is where unmatched contacts go.",
      );
    }
  }

  await repository.remove(id);
  return target;
}

export async function updateVoicemailCondition(
  id: string,
  condition: {
    matchField: VoicemailMatchField | null;
    matchOperator: VoicemailMatchOperator | null;
    matchValues: string[] | null;
  },
  repository: CampaignVoicemailRepository,
): Promise<void> {
  const target = await repository.findById(id);
  if (!target) {
    throw new VoicemailServiceError("VOICEMAIL_NOT_FOUND", "That recording could not be found.");
  }

  // Turning the last rule into a second default, or the only default into a
  // rule, both leave the campaign without a destination for unmatched
  // contacts. Neither is allowed.
  if (condition.matchField === null && target.matchField !== null) {
    const siblings = await repository.listByCampaign(target.campaignId);
    if (siblings.some((row) => row.id !== id && row.matchField === null)) {
      throw new VoicemailServiceError(
        "DEFAULT_EXISTS",
        "This campaign already has a default recording.",
      );
    }
  }
  if (condition.matchField !== null && target.matchField === null) {
    const siblings = await repository.listByCampaign(target.campaignId);
    if (siblings.some((row) => row.id !== id)) {
      throw new VoicemailServiceError(
        "DEFAULT_REQUIRED",
        "This is the default recording — unmatched contacts need somewhere to go.",
      );
    }
  }

  assertConditionShape({
    campaignId: target.campaignId,
    label: target.label,
    ...condition,
  });

  await repository.updateCondition(id, condition);
}
```

Note on `objectPath`: the service leaves it empty and the **repository** fills it, because the path has to embed the row's own id. `SupabaseCampaignVoicemailRepository.create` generates the uuid with `crypto.randomUUID()` and sets `object_path` to `newVoicemailObjectPath(campaignId, id)`. `MemoryRepository.create` in the test does the same:

```ts
  async create(input: Omit<CampaignVoicemail, "id">) {
    const id = `vm-${this.rows.length + 1}`;
    const row = { ...input, id, objectPath: input.objectPath || `${input.campaignId}/${id}.mp3` };
    this.rows.push(row);
    return row;
  }
```

- [ ] **Step 4: Write the repository**

Create `src/lib/campaigns/voicemail-repository.ts`:

```ts
import type { CampaignVoicemailRepository } from "@/lib/campaigns/voicemail-service";
import { newVoicemailObjectPath } from "@/lib/campaigns/voicemail";
import type {
  CampaignVoicemail,
  VoicemailMatchField,
  VoicemailMatchOperator,
} from "@/lib/campaigns/voicemail-rules";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

interface VoicemailRow {
  id: string;
  campaign_id: string;
  label: string;
  object_path: string;
  position: number;
  match_field: VoicemailMatchField | null;
  match_operator: VoicemailMatchOperator | null;
  match_values: string[] | null;
}

const VOICEMAIL_COLUMNS =
  "id, campaign_id, label, object_path, position, match_field, match_operator, match_values";

function toVoicemail(row: VoicemailRow): CampaignVoicemail {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    label: row.label,
    objectPath: row.object_path,
    position: row.position,
    matchField: row.match_field,
    matchOperator: row.match_operator,
    matchValues: row.match_values,
  };
}

export class SupabaseCampaignVoicemailRepository implements CampaignVoicemailRepository {
  private readonly admin = createAdminSupabaseClient();

  async listByCampaign(campaignId: string): Promise<CampaignVoicemail[]> {
    const { data, error } = await this.admin
      .from("campaign_voicemails")
      .select(VOICEMAIL_COLUMNS)
      .eq("campaign_id", campaignId)
      .order("position");
    if (error) throw error;
    return ((data || []) as VoicemailRow[]).map(toVoicemail);
  }

  async findById(id: string): Promise<CampaignVoicemail | null> {
    const { data, error } = await this.admin
      .from("campaign_voicemails")
      .select(VOICEMAIL_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? toVoicemail(data as VoicemailRow) : null;
  }

  async create(input: Omit<CampaignVoicemail, "id">): Promise<CampaignVoicemail> {
    // The id is generated here rather than by the database default, because
    // object_path has to embed it and we want both written in one insert.
    const id = crypto.randomUUID();
    const { data, error } = await this.admin
      .from("campaign_voicemails")
      .insert({
        id,
        campaign_id: input.campaignId,
        label: input.label,
        object_path: input.objectPath || newVoicemailObjectPath(input.campaignId, id),
        position: input.position,
        match_field: input.matchField,
        match_operator: input.matchOperator,
        match_values: input.matchValues,
      })
      .select(VOICEMAIL_COLUMNS)
      .single();
    if (error || !data) throw error || new Error("Voicemail insert returned no record");
    return toVoicemail(data as VoicemailRow);
  }

  async updateCondition(
    id: string,
    condition: {
      matchField: VoicemailMatchField | null;
      matchOperator: VoicemailMatchOperator | null;
      matchValues: string[] | null;
    },
  ): Promise<void> {
    const { error } = await this.admin
      .from("campaign_voicemails")
      .update({
        match_field: condition.matchField,
        match_operator: condition.matchOperator,
        match_values: condition.matchValues,
      })
      .eq("id", id);
    if (error) throw error;
  }

  async updateLabel(id: string, label: string): Promise<void> {
    const { error } = await this.admin.from("campaign_voicemails").update({ label }).eq("id", id);
    if (error) throw error;
  }

  async remove(id: string): Promise<void> {
    const { error } = await this.admin.from("campaign_voicemails").delete().eq("id", id);
    if (error) throw error;
  }

  async move(id: string, direction: "up" | "down"): Promise<void> {
    const { error } = await this.admin.rpc("move_campaign_voicemail", {
      p_id: id,
      p_direction: direction,
    });
    if (error) throw error;
  }

  async nextPosition(campaignId: string): Promise<number> {
    const { data, error } = await this.admin
      .from("campaign_voicemails")
      .select("position")
      .eq("campaign_id", campaignId)
      .order("position", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    const row = data as { position: number } | null;
    return row ? row.position + 1 : 0;
  }

  async listFieldValues(campaignId: string, field: VoicemailMatchField): Promise<string[]> {
    const { data, error } = await this.admin.rpc("campaign_contact_field_values", {
      p_campaign_id: campaignId,
      p_field: field,
    });
    if (error) throw error;
    return (data || []) as string[];
  }
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- src/test/voicemail-service.test.ts`
Expected: PASS, all tests green.

- [ ] **Step 6: Lint, typecheck, and commit**

`npm run typecheck` still reports the three caller errors from Task 3; confirm no *new* errors appear in the files this task created.

```bash
npm run lint
git add src/lib/campaigns/voicemail-repository.ts src/lib/campaigns/voicemail-service.ts src/test/voicemail-service.test.ts
git commit -m "feat: add campaign voicemail repository and service"
```

---

### Task 5: Contact match-context lookup

The drop route needs three fields off the contact, plus its campaign for the cross-campaign assertion.

**Files:**
- Modify: `src/lib/contacts/supabase-repository.ts`
- Modify: `src/lib/contacts/service.ts` (add to the `ContactRepository` interface)
- Test: `src/test/contacts-supabase-repository.test.ts`

**Interfaces:**
- Consumes: `VoicemailMatchContext` from Task 2.
- Produces: `ContactRepository.getVoicemailMatchContext(contactId: string): Promise<(VoicemailMatchContext & { campaignId: string }) | null>`

- [ ] **Step 1: Write the failing test**

Append to `src/test/contacts-supabase-repository.test.ts`, inside the existing top-level `describe` for the repository (match the file's existing mock setup for `createAdminSupabaseClient`):

```ts
  it("reads only the matchable fields and the campaign for voicemail selection", async () => {
    const repository = new SupabaseContactRepository();
    mockSingleRow({
      campaign_id: "campaign-1",
      member_status: "Current (Voting)",
      preferred_language: "en_US",
      tags: ["green party member"],
    });

    const context = await repository.getVoicemailMatchContext("contact-1");

    expect(context).toEqual({
      campaignId: "campaign-1",
      memberStatus: "Current (Voting)",
      preferredLanguage: "en_US",
      tags: ["green party member"],
    });
  });

  it("returns null when the contact does not exist", async () => {
    const repository = new SupabaseContactRepository();
    mockSingleRow(null);

    expect(await repository.getVoicemailMatchContext("missing")).toBeNull();
  });
```

If the file has no `mockSingleRow` helper, reuse whatever the existing `getCampaignId` test in that file uses to stub a `maybeSingle()` result, and name the local helper to match.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/test/contacts-supabase-repository.test.ts`
Expected: FAIL — `repository.getVoicemailMatchContext is not a function`.

- [ ] **Step 3: Add the interface method**

In `src/lib/contacts/service.ts`, add to the `ContactRepository` interface:

```ts
  getVoicemailMatchContext(
    contactId: string,
  ): Promise<(VoicemailMatchContext & { campaignId: string }) | null>;
```

and add the import at the top of the file:

```ts
import type { VoicemailMatchContext } from "@/lib/campaigns/voicemail-rules";
```

- [ ] **Step 4: Implement it on the repository**

In `src/lib/contacts/supabase-repository.ts`, add to `SupabaseContactRepository` (next to `getCampaignId`, which it parallels):

```ts
  // Deliberately narrow: the three matchable fields plus the campaign for the
  // cross-campaign assertion. The phone number must not travel with this.
  async getVoicemailMatchContext(
    contactId: string,
  ): Promise<(VoicemailMatchContext & { campaignId: string }) | null> {
    const { data, error } = await this.admin
      .from("contacts")
      .select("campaign_id, member_status, preferred_language, tags")
      .eq("id", contactId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const row = data as {
      campaign_id: string;
      member_status: string | null;
      preferred_language: string | null;
      tags: string[] | null;
    };
    return {
      campaignId: row.campaign_id,
      memberStatus: row.member_status,
      preferredLanguage: row.preferred_language,
      tags: row.tags || [],
    };
  }
```

Add the same `VoicemailMatchContext` type import to this file.

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- src/test/contacts-supabase-repository.test.ts`
Expected: PASS.

Any other in-repo class implementing `ContactRepository` (the in-memory fakes in `src/test/contacts-service.test.ts`) now fails typecheck until it gains the method. Add a minimal `async getVoicemailMatchContext() { return null; }` to each fake.

- [ ] **Step 6: Lint and commit**

```bash
npm run lint
git add src/lib/contacts/supabase-repository.ts src/lib/contacts/service.ts src/test/contacts-supabase-repository.test.ts src/test/contacts-service.test.ts
git commit -m "feat: read contact voicemail match context"
```

---

### Task 6: TwiML factory in leaveVoicemailOwnedCall

The caller cannot know which recording to play until the session has been loaded and ownership-checked, so the prebuilt string becomes a factory.

**Files:**
- Modify: `src/lib/calls/service.ts:138-164`
- Test: `src/test/call-service.test.ts`

**Interfaces:**
- Consumes: `CallSession` from `@/lib/calls/domain`.
- Produces: `leaveVoicemailOwnedCall(input: { id: string; userId: string; twiml: (session: CallSession) => Promise<string> }, repository: CallRepository, voice: VoiceProvider): Promise<CallSession>`

- [ ] **Step 1: Update the two existing tests and add the rollback test**

In `src/test/call-service.test.ts`, change the existing "leaves voicemail" test's input from a string to a factory:

```ts
    const result = await leaveVoicemailOwnedCall(
      {
        id: baseSession.id,
        userId: baseSession.userId,
        twiml: async () => "<Response><Play>signed.mp3</Play></Response>",
      },
      repository,
      voice,
    );
```

and the Twilio-rejection test's input likewise:

```ts
      leaveVoicemailOwnedCall(
        { id: baseSession.id, userId: baseSession.userId, twiml: async () => "<Response />" },
        repository,
        voice,
      ),
```

Then add two new tests in the same `describe`:

```ts
  it("builds the TwiML from the claimed session, not the caller's guess", async () => {
    const repository = new MemoryRepository();
    const voice = new MemoryVoiceProvider();
    repository.sessions.set(baseSession.id, {
      ...baseSession,
      status: "active",
      recipientCallSid: "CAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    const seen: string[] = [];

    await leaveVoicemailOwnedCall(
      {
        id: baseSession.id,
        userId: baseSession.userId,
        twiml: async (session) => {
          seen.push(session.contactId);
          return "<Response />";
        },
      },
      repository,
      voice,
    );

    expect(seen).toEqual([contactId]);
  });

  it("keeps the volunteer active when the TwiML factory fails", async () => {
    const repository = new MemoryRepository();
    const voice = new MemoryVoiceProvider();
    repository.sessions.set(baseSession.id, {
      ...baseSession,
      status: "active",
      recipientCallSid: "CAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });

    await expect(
      leaveVoicemailOwnedCall(
        {
          id: baseSession.id,
          userId: baseSession.userId,
          twiml: async () => {
            throw new Error("Voicemail media is unavailable");
          },
        },
        repository,
        voice,
      ),
    ).rejects.toThrow("Voicemail media is unavailable");

    // claimVoicemail already moved the row to voicemail_requested, so without
    // the rollback the call would be stranded there.
    const session = repository.sessions.get(baseSession.id);
    expect(session?.status).toBe("active");
    expect(session?.voicemailState).toBe("failed");
    expect(voice.redirects).toEqual([]);
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/test/call-service.test.ts`
Expected: FAIL — the factory is called as a value (`voice.redirectCall` receives a function), and the rollback test finds `status` still `voicemail_requested`.

- [ ] **Step 3: Change the implementation**

Replace `leaveVoicemailOwnedCall` in `src/lib/calls/service.ts`:

```ts
export async function leaveVoicemailOwnedCall(
  input: { id: string; userId: string; twiml: (session: CallSession) => Promise<string> },
  repository: CallRepository,
  voice: VoiceProvider,
): Promise<CallSession> {
  const session = await repository.claimVoicemail(input.id, input.userId);
  if (!session) {
    throw new CallServiceError("CALL_NOT_READY", "Voicemail is not available for this call.");
  }

  if (!session.recipientCallSid) {
    await repository.transition(session.id, "active", { voicemailState: "failed" });
    throw new CallServiceError("CALL_NOT_READY", "The recipient is no longer connected.");
  }

  // The factory runs here, after ownership is confirmed, so it can select a
  // recording from the verified session's contact. claimVoicemail has already
  // moved the row, so a failure in the factory has to roll back exactly like
  // a redirect failure does -- otherwise the call is stranded in
  // voicemail_requested with no way forward.
  let twiml: string;
  try {
    twiml = await input.twiml(session);
  } catch (error) {
    await repository.transition(session.id, "active", { voicemailState: "failed" });
    throw error;
  }

  try {
    await voice.redirectCall(session.recipientCallSid, twiml);
    await repository.transition(session.id, "completed", {
      voicemailState: "playing",
    });
  } catch (error) {
    await repository.transition(session.id, "active", { voicemailState: "failed" });
    throw error;
  }

  return getOwnedCall(session.id, input.userId, repository);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- src/test/call-service.test.ts`
Expected: PASS, all tests green.

- [ ] **Step 5: Lint and commit**

```bash
npm run lint
git add src/lib/calls/service.ts src/test/call-service.test.ts
git commit -m "feat: build voicemail TwiML from the claimed call session"
```

---

### Task 7: Drop route selects the recording

**Files:**
- Modify: `src/app/api/calls/[id]/voicemail/route.ts` (replace entire contents)
- Modify: `src/app/(volunteer)/dialer/page.tsx:11` and `:56`
- Test: `src/test/voicemail-drop-route.test.ts` (create)

**Interfaces:**
- Consumes: `selectVoicemail` (Task 2), `createVoicemailSignedUrl` (Task 3), `SupabaseCampaignVoicemailRepository` (Task 4), `getVoicemailMatchContext` (Task 5), the factory signature (Task 6).
- Produces: no new exports. Response shape is unchanged: `{ call: publicCall(call) }`.
- Also repairs `src/app/(volunteer)/dialer/page.tsx`, which Task 3's removal of
  `hasCampaignVoicemail` broke. The plan originally missed this caller; it is
  volunteer-facing, so it belongs here rather than with the admin UI in Task 9.

- [ ] **Step 1: Write the failing test**

Create `src/test/voicemail-drop-route.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallSession } from "@/lib/calls/domain";

const requireVolunteerSession = vi.fn();
const leaveVoicemailOwnedCall = vi.fn();
const createVoicemailSignedUrl = vi.fn();
const getVoicemailMatchContext = vi.fn();
const listByCampaign = vi.fn();

// The route reaches getServerConfig() directly for appBaseUrl, unlike sibling
// route tests where the module that touches config is itself mocked. Without
// this mock the file only passes when the developer happens to have sourced
// .env.local -- i.e. it fails in CI and on a fresh clone.
vi.mock("@/lib/config", () => ({
  getServerConfig: () => ({ appBaseUrl: "http://localhost:3000" }),
}));
// safeErrorResponse does an `instanceof AuthorizationError` check, so the mocked
// session module has to export it -- otherwise the check itself throws and masks
// whatever the real failure was.
vi.mock("@/lib/auth/session", () => ({
  requireVolunteerSession,
  AuthorizationError: class AuthorizationError extends Error {},
}));
vi.mock("@/lib/calls/service", () => ({ leaveVoicemailOwnedCall }));
vi.mock("@/lib/calls/supabase-repository", () => ({
  SupabaseCallRepository: class {},
  publicCall: (call: unknown) => call,
}));
vi.mock("@/lib/twilio/client", () => ({ createTwilioVoiceProvider: () => ({}) }));
vi.mock("@/lib/campaigns/voicemail", () => ({ createVoicemailSignedUrl }));
vi.mock("@/lib/contacts/supabase-repository", () => ({
  SupabaseContactRepository: class {
    getVoicemailMatchContext = getVoicemailMatchContext;
  },
}));
vi.mock("@/lib/campaigns/voicemail-repository", () => ({
  SupabaseCampaignVoicemailRepository: class {
    listByCampaign = listByCampaign;
  },
}));

const { POST } = await import("@/app/api/calls/[id]/voicemail/route");

const campaignId = "11111111-1111-4111-8111-111111111111";
const contactId = "44444444-4444-4444-8444-444444444444";
const callId = "22222222-2222-4222-8222-222222222222";

const session = { id: callId, contactId } as CallSession;

function params() {
  return { params: Promise.resolve({ id: callId }) };
}

// Runs the factory the route handed to leaveVoicemailOwnedCall.
async function capturedTwiml(): Promise<string> {
  const input = leaveVoicemailOwnedCall.mock.calls[0][0];
  return input.twiml(session);
}

describe("POST /api/calls/[id]/voicemail", () => {
  beforeEach(() => {
    requireVolunteerSession.mockResolvedValue({ id: "user-1", campaignId });
    leaveVoicemailOwnedCall.mockResolvedValue({ id: callId });
    createVoicemailSignedUrl.mockResolvedValue("https://signed.example/audio.mp3");
    getVoicemailMatchContext.mockResolvedValue({
      campaignId,
      memberStatus: "Expired (Non-Voting)",
      preferredLanguage: "en_US",
      tags: [],
    });
    listByCampaign.mockResolvedValue([
      {
        id: "vm-members",
        campaignId,
        label: "Members",
        objectPath: `${campaignId}/vm-members.mp3`,
        position: 1,
        matchField: "member_status",
        matchOperator: "in",
        matchValues: ["Current (Voting)"],
      },
      {
        id: "vm-default",
        campaignId,
        label: "Default",
        objectPath: `${campaignId}.mp3`,
        position: 0,
        matchField: null,
        matchOperator: null,
        matchValues: null,
      },
    ]);
  });

  it("signs the default recording for a contact no rule matches", async () => {
    await POST(new Request("http://localhost/api/calls/x/voicemail", { method: "POST" }), params());
    const twiml = await capturedTwiml();

    expect(createVoicemailSignedUrl).toHaveBeenCalledWith(`${campaignId}.mp3`);
    expect(twiml).toContain("https://signed.example/audio.mp3");
  });

  it("signs the matching recording when a rule fires", async () => {
    getVoicemailMatchContext.mockResolvedValue({
      campaignId,
      memberStatus: "Current (Voting)",
      preferredLanguage: "en_US",
      tags: [],
    });

    await POST(new Request("http://localhost/api/calls/x/voicemail", { method: "POST" }), params());
    await capturedTwiml();

    expect(createVoicemailSignedUrl).toHaveBeenCalledWith(`${campaignId}/vm-members.mp3`);
  });

  it("refuses when the contact belongs to another campaign", async () => {
    getVoicemailMatchContext.mockResolvedValue({
      campaignId: "99999999-9999-4999-8999-999999999999",
      memberStatus: "Current (Voting)",
      preferredLanguage: "en_US",
      tags: [],
    });

    await POST(new Request("http://localhost/api/calls/x/voicemail", { method: "POST" }), params());
    await expect(capturedTwiml()).rejects.toThrow("Voicemail media is unavailable");
  });

  it("refuses when the campaign has no recording at all", async () => {
    listByCampaign.mockResolvedValue([]);

    await POST(new Request("http://localhost/api/calls/x/voicemail", { method: "POST" }), params());
    await expect(capturedTwiml()).rejects.toThrow("Voicemail media is unavailable");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/test/voicemail-drop-route.test.ts`
Expected: FAIL — the route still imports `createCampaignVoicemailSignedUrl`, which the mock no longer provides.

- [ ] **Step 3: Rewrite the route**

Replace the whole of `src/app/api/calls/[id]/voicemail/route.ts`:

```ts
import { requireVolunteerSession } from "@/lib/auth/session";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import { selectVoicemail } from "@/lib/campaigns/voicemail-rules";
import { createVoicemailSignedUrl } from "@/lib/campaigns/voicemail";
import { leaveVoicemailOwnedCall } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { getServerConfig } from "@/lib/config";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { createTwilioVoiceProvider } from "@/lib/twilio/client";
import { voicemailTwiml } from "@/lib/twilio/twiml";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireVolunteerSession();
    const { id } = await params;
    const config = getServerConfig();
    const completionUrl = `${config.appBaseUrl}/api/twilio/voicemail-complete?session=${encodeURIComponent(id)}`;

    const call = await leaveVoicemailOwnedCall(
      {
        id,
        userId: user.id,
        // Runs after the call is claimed and ownership-checked, so the
        // recording is chosen from the verified session's own contact.
        twiml: async (session) => {
          const contact = await new SupabaseContactRepository().getVoicemailMatchContext(
            session.contactId,
          );
          // The claim flow already guarantees this; the assertion is defence
          // in depth, matching the existing contact-privacy posture.
          if (!contact || contact.campaignId !== user.campaignId) {
            throw new Error("Voicemail media is unavailable");
          }

          const voicemails = await new SupabaseCampaignVoicemailRepository().listByCampaign(
            user.campaignId,
          );
          const selected = selectVoicemail(contact, voicemails);
          if (!selected) {
            throw new Error("Voicemail media is unavailable");
          }

          const signedUrl = await createVoicemailSignedUrl(selected.objectPath);
          if (!signedUrl) {
            throw new Error("Voicemail media is unavailable");
          }

          return voicemailTwiml(signedUrl, completionUrl);
        },
      },
      new SupabaseCallRepository(),
      createTwilioVoiceProvider(),
    );

    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- src/test/voicemail-drop-route.test.ts`
Expected: PASS, all four tests green.

- [ ] **Step 5: Repair the volunteer dialer page**

`src/app/(volunteer)/dialer/page.tsx` imports `hasCampaignVoicemail` at line 11 and
uses it at line 56 to set `voicemailAvailable`, which gates the **Leave voicemail**
button passed to `<Dialer>` at line 68. Task 3 removed that function, so this page
does not compile until it is repaired here.

Replace the import:

```ts
import { listExistingVoicemailObjects } from "@/lib/campaigns/voicemail";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
```

and replace the `voicemailAvailable` line:

```ts
  // The button is enabled when the campaign has at least one recording with an
  // MP3 actually behind it. Per-contact precision isn't possible here — the page
  // renders before a contact is claimed — and campaign-level presence is exactly
  // what this check meant before conditional voicemails existed. The drop route
  // still refuses safely if no rule matches for the specific contact.
  const [voicemailRows, presentObjects] = await Promise.all([
    new SupabaseCampaignVoicemailRepository().listByCampaign(session.campaignId),
    listExistingVoicemailObjects(session.campaignId),
  ]);
  const voicemailAvailable = voicemailRows.some((row) => presentObjects.has(row.objectPath));
```

Leave everything else on the page unchanged.

- [ ] **Step 6: Lint and commit**

```bash
npm run lint
git add src/app/api/calls/[id]/voicemail/route.ts "src/app/(volunteer)/dialer/page.tsx" src/test/voicemail-drop-route.test.ts
git commit -m "feat: select the matching voicemail when a volunteer drops one"
```

---

### Task 8: Admin API routes

**Files:**
- Delete: `src/app/api/admin/campaigns/[id]/voicemail/route.ts`
- Create: `src/lib/campaigns/voicemail-condition-input.ts` (shared multipart parsing for POST and PATCH)
- Create: `src/app/api/admin/campaigns/[id]/voicemails/route.ts` (POST — create with MP3)
- Create: `src/app/api/admin/campaigns/[id]/voicemails/[voicemailId]/route.ts` (PATCH, DELETE)
- Create: `src/app/api/admin/campaigns/[id]/voicemails/[voicemailId]/move/route.ts` (POST)
- Test: `src/test/admin-voicemail-routes.test.ts` (create)
- Modify: `src/test/admin-campaigns-routes.test.ts` (drop the `uploadVoicemailRoute` import, its mock, and its tests — that route no longer exists)

**Interfaces:**
- Consumes: `createVoicemail`, `deleteVoicemail`, `updateVoicemailCondition`, `VoicemailServiceError`, `SupabaseCampaignVoicemailRepository` (Task 4); `uploadVoicemailObject`, `deleteVoicemailObject` (Task 3); `isVoicemailMatchField`, `isVoicemailMatchOperator` (Task 2); `getManagedCampaign` from `@/lib/campaigns/service`.
- Produces: `parseConditionInput(formData: FormData): ParseConditionResult` and `isFileLike(value: unknown)` from `@/lib/campaigns/voicemail-condition-input`. Task 9's UI posts to these routes but imports nothing from them.

- [ ] **Step 1: Write the failing test**

Create `src/test/admin-voicemail-routes.test.ts`:

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken } from "@/lib/auth/session";

const resolveAdminActor = vi.fn();
const getManagedCampaign = vi.fn();
const createVoicemail = vi.fn();
const deleteVoicemail = vi.fn();
const updateVoicemailCondition = vi.fn();
const uploadVoicemailObject = vi.fn();
const deleteVoicemailObject = vi.fn();
const move = vi.fn();
const findById = vi.fn();

vi.mock("@/lib/auth/admins", () => ({ resolveAdminActor }));
vi.mock("@/lib/campaigns/supabase-repository", () => ({ SupabaseCampaignRepository: class {} }));
vi.mock("@/lib/campaigns/service", () => ({
  getManagedCampaign,
  CampaignServiceError: class CampaignServiceError extends Error {
    constructor(
      public readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("@/lib/campaigns/voicemail-service", () => ({
  createVoicemail,
  deleteVoicemail,
  updateVoicemailCondition,
  VoicemailServiceError: class VoicemailServiceError extends Error {
    constructor(
      public readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("@/lib/campaigns/voicemail-repository", () => ({
  SupabaseCampaignVoicemailRepository: class {
    move = move;
    findById = findById;
  },
}));
vi.mock("@/lib/campaigns/voicemail", () => ({ uploadVoicemailObject, deleteVoicemailObject }));

let sessionCookieValue: string | undefined;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "dialer_session" && sessionCookieValue ? { value: sessionCookieValue } : undefined,
  }),
}));

const { POST: createRoute } = await import("@/app/api/admin/campaigns/[id]/voicemails/route");
const { DELETE: deleteRoute, PATCH: patchRoute } = await import(
  "@/app/api/admin/campaigns/[id]/voicemails/[voicemailId]/route"
);
const { POST: moveRoute } = await import(
  "@/app/api/admin/campaigns/[id]/voicemails/[voicemailId]/move/route"
);

const campaignId = "11111111-1111-4111-8111-111111111111";
const actor = { id: "admin-1", name: "Will", isSuperAdmin: true };

function multipart(fields: Record<string, string>, withFile = true) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  if (withFile) body.set("file", new File([new Uint8Array([1, 2, 3])], "vm.mp3", { type: "audio/mpeg" }));
  return new Request(`http://localhost/api/admin/campaigns/${campaignId}/voicemails`, {
    method: "POST",
    body,
  });
}

describe("admin voicemail routes", () => {
  beforeEach(async () => {
    sessionCookieValue = await createSessionToken({ id: actor.id, name: actor.name, role: "admin" });
    resolveAdminActor.mockResolvedValue(actor);
    getManagedCampaign.mockResolvedValue({ id: campaignId });
    createVoicemail.mockResolvedValue({
      id: "vm-1",
      campaignId,
      objectPath: `${campaignId}/vm-1.mp3`,
    });
    deleteVoicemail.mockResolvedValue({ id: "vm-1", objectPath: `${campaignId}/vm-1.mp3` });
    findById.mockResolvedValue({
      id: "vm-1",
      campaignId,
      label: "Members",
      objectPath: `${campaignId}/vm-1.mp3`,
      position: 1,
      matchField: "member_status",
      matchOperator: "in",
      matchValues: ["Current (Voting)"],
    });
  });

  it("creates a conditional recording and uploads its MP3 to the row's path", async () => {
    const response = await createRoute(
      multipart({
        label: "Members",
        matchField: "member_status",
        matchOperator: "in",
        matchValues: JSON.stringify(["Current (Voting)"]),
      }),
      { params: Promise.resolve({ id: campaignId }) },
    );

    expect(response.status).toBe(200);
    expect(createVoicemail).toHaveBeenCalledWith(
      {
        campaignId,
        label: "Members",
        matchField: "member_status",
        matchOperator: "in",
        matchValues: ["Current (Voting)"],
      },
      expect.anything(),
    );
    expect(uploadVoicemailObject).toHaveBeenCalledWith(`${campaignId}/vm-1.mp3`, expect.anything());
  });

  it("rejects a create with no MP3", async () => {
    const response = await createRoute(multipart({ label: "Members" }, false), {
      params: Promise.resolve({ id: campaignId }),
    });

    expect(response.status).toBe(400);
    expect(createVoicemail).not.toHaveBeenCalled();
  });

  it("rejects a field outside the whitelist", async () => {
    const response = await createRoute(
      multipart({
        label: "Ontario",
        matchField: "province",
        matchOperator: "in",
        matchValues: JSON.stringify(["ON"]),
      }),
      { params: Promise.resolve({ id: campaignId }) },
    );

    expect(response.status).toBe(400);
    expect(createVoicemail).not.toHaveBeenCalled();
  });

  it("deletes the row and its storage object together", async () => {
    const response = await deleteRoute(
      new Request("http://localhost", { method: "DELETE" }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }) },
    );

    expect(response.status).toBe(200);
    expect(deleteVoicemailObject).toHaveBeenCalledWith(`${campaignId}/vm-1.mp3`);
  });

  it("surfaces a refused default deletion as a 400", async () => {
    const { VoicemailServiceError } = await import("@/lib/campaigns/voicemail-service");
    deleteVoicemail.mockRejectedValue(
      new VoicemailServiceError("DEFAULT_REQUIRED", "Delete the conditional recordings first."),
    );

    const response = await deleteRoute(
      new Request("http://localhost", { method: "DELETE" }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-default" }) },
    );

    expect(response.status).toBe(400);
    expect(deleteVoicemailObject).not.toHaveBeenCalled();
  });

  it("edits a rule without touching its MP3", async () => {
    const body = new FormData();
    body.set("matchField", "member_status");
    body.set("matchOperator", "not_in");
    body.set("matchValues", JSON.stringify(["Expired (Non-Voting)", "Lapsed (Non-Voting)"]));

    const response = await patchRoute(
      new Request("http://localhost", { method: "PATCH", body }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }) },
    );

    expect(response.status).toBe(200);
    expect(updateVoicemailCondition).toHaveBeenCalledWith(
      "vm-1",
      {
        matchField: "member_status",
        matchOperator: "not_in",
        matchValues: ["Expired (Non-Voting)", "Lapsed (Non-Voting)"],
      },
      expect.anything(),
    );
    expect(uploadVoicemailObject).not.toHaveBeenCalled();
  });

  it("replaces the MP3 at the row's existing path", async () => {
    const body = new FormData();
    body.set("file", new File([new Uint8Array([9])], "new.mp3", { type: "audio/mpeg" }));

    await patchRoute(new Request("http://localhost", { method: "PATCH", body }), {
      params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }),
    });

    expect(uploadVoicemailObject).toHaveBeenCalledWith(`${campaignId}/vm-1.mp3`, expect.anything());
    expect(updateVoicemailCondition).not.toHaveBeenCalled();
  });

  it("refuses to edit a recording belonging to another campaign", async () => {
    findById.mockResolvedValue({
      id: "vm-1",
      campaignId: "99999999-9999-4999-8999-999999999999",
      objectPath: "other.mp3",
      matchField: null,
    });

    const response = await patchRoute(
      new Request("http://localhost", { method: "PATCH", body: new FormData() }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }) },
    );

    expect(response.status).toBe(404);
  });

  it("moves a recording in the requested direction", async () => {
    const response = await moveRoute(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: "up" }),
      }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }) },
    );

    expect(response.status).toBe(200);
    expect(move).toHaveBeenCalledWith("vm-1", "up");
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/test/admin-voicemail-routes.test.ts`
Expected: FAIL — none of the three route modules exist.

- [ ] **Step 3: Write the shared condition parser**

Both POST and PATCH accept the same three multipart fields, so the parsing and
whitelist checks live in one place. Create
`src/lib/campaigns/voicemail-condition-input.ts`:

```ts
import {
  isVoicemailMatchField,
  isVoicemailMatchOperator,
  type VoicemailMatchField,
  type VoicemailMatchOperator,
} from "@/lib/campaigns/voicemail-rules";

export interface ParsedCondition {
  matchField: VoicemailMatchField | null;
  matchOperator: VoicemailMatchOperator | null;
  matchValues: string[] | null;
}

// Returns a friendly message instead of throwing, so the routes can answer
// with a 400 the admin form can render directly.
export type ParseConditionResult = { ok: true; condition: ParsedCondition } | { ok: false; error: string };

export function parseConditionInput(formData: FormData): ParseConditionResult {
  const rawField = String(formData.get("matchField") || "");

  // An absent field means the catch-all default, which carries no condition.
  if (!rawField) {
    return { ok: true, condition: { matchField: null, matchOperator: null, matchValues: null } };
  }

  if (!isVoicemailMatchField(rawField)) {
    return { ok: false, error: "That field cannot be used in a rule." };
  }

  const rawOperator = String(formData.get("matchOperator") || "");
  if (!isVoicemailMatchOperator(rawOperator)) {
    return { ok: false, error: "Choose how to compare the values." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(String(formData.get("matchValues") || "[]"));
  } catch {
    return { ok: false, error: "Choose at least one value." };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { ok: false, error: "Choose at least one value." };
  }

  return {
    ok: true,
    condition: {
      matchField: rawField,
      matchOperator: rawOperator,
      matchValues: parsed.map((value) => String(value)),
    },
  };
}

// Shared by both routes: the same duck-typing the previous upload route used.
// request.formData() can hand back a File built against a different global
// registry than the route module's `File` (e.g. under Vitest+jsdom, where
// undici constructs its File from node:buffer while `File` resolves to
// jsdom's class), so `instanceof File` is unreliable across that boundary.
export function isFileLike(value: unknown): value is Blob & { name: string; type: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === "function" &&
    typeof (value as { name?: unknown }).name === "string" &&
    typeof (value as { size?: unknown }).size === "number"
  );
}
```

- [ ] **Step 4: Write the create route**

Create `src/app/api/admin/campaigns/[id]/voicemails/route.ts`:

```ts
import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { getManagedCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { uploadVoicemailObject } from "@/lib/campaigns/voicemail";
import {
  isFileLike,
  parseConditionInput,
} from "@/lib/campaigns/voicemail-condition-input";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import { createVoicemail, VoicemailServiceError } from "@/lib/campaigns/voicemail-service";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id } = await params;
    await getManagedCampaign(id, actor, new SupabaseCampaignRepository());

    const formData = await request.formData();

    const uploaded = formData.get("file");
    if (!isFileLike(uploaded)) {
      return NextResponse.json({ error: "Choose an MP3 file to upload." }, { status: 400 });
    }

    const label = String(formData.get("label") || "").trim();
    if (!label) {
      return NextResponse.json({ error: "Give this recording a name." }, { status: 400 });
    }

    const parsed = parseConditionInput(formData);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    const created = await createVoicemail(
      { campaignId: id, label, ...parsed.condition },
      new SupabaseCampaignVoicemailRepository(),
    );

    // The row exists before its audio does. A failed upload leaves a row the
    // admin page marks "No MP3 uploaded", which is recoverable with Replace
    // MP3 -- better than an orphaned object with no row pointing at it.
    const file = new File([await uploaded.arrayBuffer()], uploaded.name, { type: uploaded.type });
    await uploadVoicemailObject(created.objectPath, file);

    return NextResponse.json({ voicemail: created });
  } catch (error) {
    if (error instanceof VoicemailServiceError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 5: Write the PATCH/DELETE route**

Create `src/app/api/admin/campaigns/[id]/voicemails/[voicemailId]/route.ts`:

```ts
import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { getManagedCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { deleteVoicemailObject, uploadVoicemailObject } from "@/lib/campaigns/voicemail";
import { isFileLike, parseConditionInput } from "@/lib/campaigns/voicemail-condition-input";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import {
  deleteVoicemail,
  updateVoicemailCondition,
  VoicemailServiceError,
} from "@/lib/campaigns/voicemail-service";
import { safeErrorResponse } from "@/lib/http-error";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; voicemailId: string }> },
) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id, voicemailId } = await params;
    await getManagedCampaign(id, actor, new SupabaseCampaignRepository());

    const repository = new SupabaseCampaignVoicemailRepository();
    const existing = await repository.findById(voicemailId);
    // Guards against editing another campaign's recording by id, which
    // getManagedCampaign alone would not catch.
    if (!existing || existing.campaignId !== id) {
      return NextResponse.json({ error: "That recording could not be found." }, { status: 404 });
    }

    const formData = await request.formData();

    // Validate EVERYTHING before writing anything. Updating the label first meant
    // a request bundling a valid label with an invalid condition returned 400
    // having already committed the label -- an error that implies nothing
    // happened, while something did.
    const condition = formData.has("matchField") ? parseConditionInput(formData) : null;
    if (condition && !condition.ok) {
      return NextResponse.json({ error: condition.error }, { status: 400 });
    }

    const label = formData.get("label");
    if (typeof label === "string" && label.trim()) {
      await repository.updateLabel(voicemailId, label.trim());
    }

    // Editing the rule matters because re-creating the recording would mean
    // re-uploading the MP3 -- the object is deleted along with its row.
    // Absent field => no condition change requested; an explicit empty
    // matchField would mean "make this the default", which the service
    // rejects unless it is the only recording.
    if (condition && condition.ok) {
      await updateVoicemailCondition(voicemailId, condition.condition, repository);
    }

    const uploaded = formData.get("file");
    if (isFileLike(uploaded)) {
      // Writes to the row's existing path, so the rule and its audio stay
      // bound together across a replacement.
      const file = new File([await uploaded.arrayBuffer()], uploaded.name, { type: uploaded.type });
      await uploadVoicemailObject(existing.objectPath, file);
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof VoicemailServiceError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return safeErrorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; voicemailId: string }> },
) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id, voicemailId } = await params;
    await getManagedCampaign(id, actor, new SupabaseCampaignRepository());

    // getManagedCampaign authorises the CAMPAIGN in the URL, not this voicemail
    // id. Without this check an owner of campaign A could delete campaign B's
    // recording by pairing A's id with B's voicemailId -- the service takes an id
    // alone, and the repository deletes through a service-role client that
    // bypasses RLS, so there is no backstop below this line.
    const repository = new SupabaseCampaignVoicemailRepository();
    const existing = await repository.findById(voicemailId);
    if (!existing || existing.campaignId !== id) {
      return NextResponse.json({ error: "That recording could not be found." }, { status: 404 });
    }

    const removed = await deleteVoicemail(voicemailId, repository);
    // The row goes before the object, so a storage failure leaves an orphaned
    // object rather than a row pointing at nothing.
    await deleteVoicemailObject(removed.objectPath);

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (error instanceof VoicemailServiceError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 6: Write the move route**

Create `src/app/api/admin/campaigns/[id]/voicemails/[voicemailId]/move/route.ts`:

```ts
import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { getManagedCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; voicemailId: string }> },
) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id, voicemailId } = await params;
    await getManagedCampaign(id, actor, new SupabaseCampaignRepository());

    // Same ownership guard as DELETE and PATCH: the move RPC derives the campaign
    // FROM the row and never compares it against a caller-supplied campaign, so
    // without this an owner of one campaign could reorder another's recordings.
    const repository = new SupabaseCampaignVoicemailRepository();
    const existing = await repository.findById(voicemailId);
    if (!existing || existing.campaignId !== id) {
      return NextResponse.json({ error: "That recording could not be found." }, { status: 404 });
    }

    const body = (await request.json().catch(() => ({}))) as { direction?: string };
    if (body.direction !== "up" && body.direction !== "down") {
      return NextResponse.json({ error: "Choose a direction." }, { status: 400 });
    }

    await repository.move(voicemailId, body.direction);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 7: Remove the old upload route and its tests**

```bash
git rm src/app/api/admin/campaigns/[id]/voicemail/route.ts
```

In `src/test/admin-campaigns-routes.test.ts`, delete the `uploadCampaignVoicemail` mock declaration, the `vi.mock("@/lib/campaigns/voicemail", ...)` line, the `uploadVoicemailRoute` import, and every test that exercises it. Those cases now live in `admin-voicemail-routes.test.ts`.

- [ ] **Step 8: Run the full suite**

Run: `npm test`
Expected: PASS. If `admin-campaigns-routes.test.ts` still references the removed route, finish deleting those cases.

- [ ] **Step 9: Lint, typecheck, and commit**

```bash
npm run lint && npm run typecheck
git add -A src/app/api/admin/campaigns src/test/admin-voicemail-routes.test.ts src/test/admin-campaigns-routes.test.ts
git commit -m "feat: add admin routes for campaign voicemail recordings"
```

---

### Task 9: Admin UI and documentation

**Files:**
- Delete: `src/components/campaign-voicemail-form.tsx`
- Create: `src/components/campaign-voicemail-condition-fields.tsx`
- Create: `src/components/campaign-voicemail-list.tsx`
- Modify: `src/app/admin/campaigns/[id]/page.tsx:82` and `:113-116`
- Test: `src/test/campaign-voicemail-list.test.tsx` (create)
- Modify: `README.md` (the "Upload the voicemail" and "Replace the voicemail" sections)

**Interfaces:**
- Consumes: `listExistingVoicemailObjects` (Task 3); `SupabaseCampaignVoicemailRepository` (Task 4); the routes from Task 8.
- Produces: `CampaignVoicemailConditionFields` + `MatchField` + `FIELD_LABELS` from `@/components/campaign-voicemail-condition-fields`; `CampaignVoicemailList` + `VoicemailListItem` from `@/components/campaign-voicemail-list`.

- [ ] **Step 1: Write the failing test**

Create `src/test/campaign-voicemail-list.test.tsx`:

```tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignVoicemailList } from "@/components/campaign-voicemail-list";

const refresh = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const campaignId = "11111111-1111-4111-8111-111111111111";

const recordings = [
  {
    id: "vm-members",
    label: "Members",
    position: 1,
    matchField: "member_status" as const,
    matchOperator: "in" as const,
    matchValues: ["Current (Voting)"],
    hasAudio: true,
  },
  {
    id: "vm-default",
    label: "Default",
    position: 0,
    matchField: null,
    matchOperator: null,
    matchValues: null,
    hasAudio: false,
  },
];

const fieldValues = {
  member_status: ["Current (Voting)", "Expired (Non-Voting)"],
  preferred_language: ["en_US", "fr_CA"],
  tags: ["green party member", "youth"],
};

describe("CampaignVoicemailList", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    refresh.mockReset();
  });

  it("summarises each recording's condition and renders the default last", () => {
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    expect(screen.getByText(/Membership status is one of Current \(Voting\)/)).toBeInTheDocument();
    expect(screen.getByText("Everyone else")).toBeInTheDocument();

    const labels = screen.getAllByRole("heading", { level: 3 }).map((node) => node.textContent);
    expect(labels).toEqual(["Members", "Default"]);
  });

  it("flags a recording that has no MP3 behind it", () => {
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    expect(screen.getByText("No MP3 uploaded")).toBeInTheDocument();
  });

  it("offers only values present in this campaign's contacts", async () => {
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    await user.selectOptions(screen.getByLabelText("Field"), "member_status");

    expect(screen.getByLabelText("Current (Voting)")).toBeInTheDocument();
    expect(screen.getByLabelText("Expired (Non-Voting)")).toBeInTheDocument();
    expect(screen.queryByLabelText("Lapsed (Non-Voting)")).not.toBeInTheDocument();
  });

  it("does not offer a second default when one already exists", () => {
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    const options = Array.from(screen.getByLabelText("Field").querySelectorAll("option")).map(
      (option) => option.textContent,
    );
    expect(options).not.toContain("Everyone else (default)");
  });

  it("posts a move when the reorder button is clicked", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true }));
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    await user.click(screen.getByRole("button", { name: "Move Members down" }));

    expect(fetch).toHaveBeenCalledWith(
      `/api/admin/campaigns/${campaignId}/voicemails/vm-members/move`,
      expect.objectContaining({ method: "POST" }),
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/test/campaign-voicemail-list.test.tsx`
Expected: FAIL — cannot resolve `@/components/campaign-voicemail-list`.

- [ ] **Step 3: Write the condition-fields sub-component**

The field / operator / values controls are needed twice — once by the add
form, once by each conditional row's edit form — so they live in their own
file rather than being duplicated.

Create `src/components/campaign-voicemail-condition-fields.tsx`:

```tsx
"use client";

export type MatchField = "member_status" | "preferred_language" | "tags";

export const FIELD_LABELS: Record<MatchField, string> = {
  member_status: "Membership status",
  preferred_language: "Preferred language",
  tags: "Tags",
};

export function CampaignVoicemailConditionFields({
  idPrefix,
  field,
  operator,
  selected,
  fieldValues,
  allowDefault,
  onFieldChange,
  onOperatorChange,
  onSelectedChange,
}: {
  idPrefix: string;
  field: MatchField | "";
  operator: "in" | "not_in";
  selected: string[];
  fieldValues: Record<MatchField, string[]>;
  allowDefault: boolean;
  onFieldChange: (field: MatchField | "") => void;
  onOperatorChange: (operator: "in" | "not_in") => void;
  onSelectedChange: (values: string[]) => void;
}) {
  return (
    <>
      <div className="field-group">
        <label htmlFor={`${idPrefix}-field`}>Field</label>
        <select
          id={`${idPrefix}-field`}
          value={field}
          onChange={(event) => {
            onFieldChange(event.target.value as MatchField | "");
            onSelectedChange([]);
          }}
        >
          {/* While a campaign has no default, the ONLY legal thing to add is the
              default -- the service refuses a rule without one. Offering the other
              fields here would invite an error the service is going to reject. */}
          {allowDefault ? (
            <option value="">Everyone else (default)</option>
          ) : (
            <>
              <option value="member_status">Membership status</option>
              <option value="preferred_language">Preferred language</option>
              <option value="tags">Tags</option>
            </>
          )}
        </select>
      </div>

      {field ? (
        <>
          <div className="field-group">
            <label htmlFor={`${idPrefix}-operator`}>Comparison</label>
            <select
              id={`${idPrefix}-operator`}
              value={operator}
              onChange={(event) => onOperatorChange(event.target.value as "in" | "not_in")}
            >
              <option value="in">is one of</option>
              <option value="not_in">is not one of</option>
            </select>
          </div>

          <fieldset className="field-group">
            <legend>Values</legend>
            {/* Only values actually present in this campaign's contacts are
                offered. A rule on a value that isn't in the data could never
                fire, so there is nothing to gain from letting one be typed. */}
            {fieldValues[field].map((value) => (
              <label key={value} htmlFor={`${idPrefix}-value-${value}`}>
                <input
                  id={`${idPrefix}-value-${value}`}
                  type="checkbox"
                  checked={selected.includes(value)}
                  onChange={(event) =>
                    onSelectedChange(
                      event.target.checked
                        ? [...selected, value]
                        : selected.filter((entry) => entry !== value),
                    )
                  }
                />
                {value}
              </label>
            ))}
          </fieldset>
        </>
      ) : null}
    </>
  );
}
```

- [ ] **Step 4: Write the list component**

Create `src/components/campaign-voicemail-list.tsx`:

```tsx
"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CampaignVoicemailConditionFields,
  FIELD_LABELS,
  type MatchField,
} from "@/components/campaign-voicemail-condition-fields";

export interface VoicemailListItem {
  id: string;
  label: string;
  position: number;
  matchField: MatchField | null;
  matchOperator: "in" | "not_in" | null;
  matchValues: string[] | null;
  hasAudio: boolean;
}

function describeCondition(item: VoicemailListItem): string {
  if (!item.matchField || !item.matchOperator || !item.matchValues) return "Everyone else";
  const verb = item.matchOperator === "in" ? "is one of" : "is not one of";
  return `${FIELD_LABELS[item.matchField]} ${verb} ${item.matchValues.join(", ")}`;
}

export function CampaignVoicemailList({
  campaignId,
  voicemails,
  fieldValues,
}: {
  campaignId: string;
  voicemails: VoicemailListItem[];
  fieldValues: Record<MatchField, string[]>;
}) {
  const router = useRouter();
  const hasDefault = voicemails.some((item) => item.matchField === null);
  // When a default already exists the "Everyone else" option is hidden, so
  // the add form must not start on a value that has no matching <option>.
  const [field, setField] = useState<MatchField | "">(hasDefault ? "member_status" : "");
  const [operator, setOperator] = useState<"in" | "not_in">("in");
  const [selected, setSelected] = useState<string[]>([]);
  const [label, setLabel] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The default is where unmatched contacts land, so it always renders last
  // regardless of its stored position -- which carries no meaning for
  // selection.
  const ordered = [
    ...voicemails.filter((item) => item.matchField !== null).sort((a, b) => a.position - b.position),
    ...voicemails.filter((item) => item.matchField === null),
  ];

  async function send(url: string, init: RequestInit, failure: string) {
    if (pending) return;
    setError(null);
    setPending(true);
    try {
      const response = await fetch(url, init);
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || failure);
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : failure);
    } finally {
      setPending(false);
    }
  }

  function move(item: VoicemailListItem, direction: "up" | "down") {
    return send(
      `/api/admin/campaigns/${campaignId}/voicemails/${item.id}/move`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction }),
      },
      "Could not reorder the recording.",
    );
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setError("Choose an MP3 file first.");
      return;
    }
    const body = new FormData();
    body.set("label", label);
    body.set("file", file);
    if (field) {
      body.set("matchField", field);
      body.set("matchOperator", operator);
      body.set("matchValues", JSON.stringify(selected));
    }
    await send(
      `/api/admin/campaigns/${campaignId}/voicemails`,
      { method: "POST", body },
      "Could not add the recording.",
    );
    setLabel("");
    setFile(null);
    setSelected([]);
    setField(hasDefault ? "member_status" : "");
  }

  async function handleEdit(event: FormEvent<HTMLFormElement>, item: VoicemailListItem) {
    event.preventDefault();
    const body = new FormData();
    body.set("matchField", field);
    body.set("matchOperator", operator);
    body.set("matchValues", JSON.stringify(selected));
    await send(
      `/api/admin/campaigns/${campaignId}/voicemails/${item.id}`,
      { method: "PATCH", body },
      "Could not update the rule.",
    );
    setEditing(null);
  }

  async function handleReplace(item: VoicemailListItem, replacement: File) {
    const body = new FormData();
    body.set("file", replacement);
    await send(
      `/api/admin/campaigns/${campaignId}/voicemails/${item.id}`,
      { method: "PATCH", body },
      "Could not replace the MP3.",
    );
  }

  return (
    <div>
      {ordered.map((item) => (
        <div className="campaign-voicemail-row" key={item.id}>
          <h3>{item.label}</h3>
          <p>{describeCondition(item)}</p>
          {item.hasAudio ? null : <p className="field-error">No MP3 uploaded</p>}

          <div className="field-group">
            <label htmlFor={`replace-${item.id}`}>{`Replace MP3 for ${item.label}`}</label>
            <input
              id={`replace-${item.id}`}
              type="file"
              accept="audio/mpeg"
              onChange={(event) => {
                const replacement = event.target.files?.[0];
                if (replacement) void handleReplace(item, replacement);
              }}
            />
          </div>

          {item.matchField === null ? null : (
            <>
              <button type="button" className="button" disabled={pending} onClick={() => move(item, "up")}>
                {`Move ${item.label} up`}
              </button>
              <button type="button" className="button" disabled={pending} onClick={() => move(item, "down")}>
                {`Move ${item.label} down`}
              </button>
              <button
                type="button"
                className="button"
                disabled={pending}
                onClick={() => {
                  setEditing(editing === item.id ? null : item.id);
                  setField(item.matchField as MatchField);
                  setOperator(item.matchOperator || "in");
                  setSelected(item.matchValues || []);
                }}
              >
                {`Edit rule for ${item.label}`}
              </button>
            </>
          )}

          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={() =>
              send(
                `/api/admin/campaigns/${campaignId}/voicemails/${item.id}`,
                { method: "DELETE" },
                "Could not delete the recording.",
              )
            }
          >
            {`Delete ${item.label}`}
          </button>

          {editing === item.id ? (
            <form className="sign-in-form" noValidate onSubmit={(event) => handleEdit(event, item)}>
              <CampaignVoicemailConditionFields
                idPrefix={`edit-${item.id}`}
                field={field}
                operator={operator}
                selected={selected}
                fieldValues={fieldValues}
                allowDefault={false}
                onFieldChange={setField}
                onOperatorChange={setOperator}
                onSelectedChange={setSelected}
              />
              <button className="button button--primary" type="submit" disabled={pending}>
                {pending ? "Saving" : "Save rule"}
              </button>
            </form>
          ) : null}
        </div>
      ))}

      <form className="sign-in-form" noValidate onSubmit={handleCreate}>
        <div className="field-group">
          <label htmlFor="voicemail-label">Name</label>
          <input id="voicemail-label" value={label} onChange={(event) => setLabel(event.target.value)} />
        </div>

        <CampaignVoicemailConditionFields
          idPrefix="voicemail"
          field={field}
          operator={operator}
          selected={selected}
          fieldValues={fieldValues}
          allowDefault={!hasDefault}
          onFieldChange={setField}
          onOperatorChange={setOperator}
          onSelectedChange={setSelected}
        />

        <div className="field-group">
          <label htmlFor="voicemail-file">MP3</label>
          <input
            id="voicemail-file"
            type="file"
            accept="audio/mpeg"
            onChange={(event) => setFile(event.target.files?.[0] || null)}
          />
        </div>

        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}

        <button className="button button--primary" type="submit" disabled={pending}>
          {pending ? "Saving" : "Add recording"}
        </button>
      </form>
    </div>
  );
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `npm test -- src/test/campaign-voicemail-list.test.tsx`
Expected: PASS.

- [ ] **Step 6: Wire up the admin page**

In `src/app/admin/campaigns/[id]/page.tsx`, replace the `hasCampaignVoicemail` import with:

```ts
import { listExistingVoicemailObjects } from "@/lib/campaigns/voicemail";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import { CampaignVoicemailList } from "@/components/campaign-voicemail-list";
```

Replace the `voicemailAvailable` entry in the `Promise.all` at line 82 with the three reads the section now needs:

```ts
  const voicemailRepository = new SupabaseCampaignVoicemailRepository();
  const [owners, stats, allAdmins, voicemailRows, presentObjects, memberStatusValues, languageValues, tagValues] =
    await Promise.all([
      listCampaignOwners(campaign.id, actor, new SupabaseCampaignRepository()),
      getContactStats(campaign.id, new SupabaseContactRepository()),
      listAdmins(),
      voicemailRepository.listByCampaign(campaign.id),
      listExistingVoicemailObjects(campaign.id),
      voicemailRepository.listFieldValues(campaign.id, "member_status"),
      voicemailRepository.listFieldValues(campaign.id, "preferred_language"),
      voicemailRepository.listFieldValues(campaign.id, "tags"),
    ]);
```

Keep the existing first three calls exactly as the file already writes them — the snippet above shows their position, not new argument lists. Then replace the `Voicemail` section body:

```tsx
        <section className="admin-card">
          <h2>Voicemail</h2>
          <CampaignVoicemailList
            campaignId={campaign.id}
            voicemails={voicemailRows.map((row) => ({
              id: row.id,
              label: row.label,
              position: row.position,
              matchField: row.matchField,
              matchOperator: row.matchOperator,
              matchValues: row.matchValues,
              hasAudio: presentObjects.has(row.objectPath),
            }))}
            fieldValues={{
              member_status: memberStatusValues,
              preferred_language: languageValues,
              tags: tagValues,
            }}
          />
        </section>
```

- [ ] **Step 7: Delete the old component**

```bash
git rm src/components/campaign-voicemail-form.tsx
```

If any test still imports it, delete those cases — `campaign-voicemail-list.test.tsx` covers this ground now.

- [ ] **Step 8: Update the README**

In the "Upload the voicemail" section, replace the single-recording description with:

> Each campaign holds one or more voicemail recordings, managed from its settings page at `/admin/campaigns/[id]` (an owner or super-admin can do this — no Supabase Storage access needed). Each recording has a name, an MP3 (keep it under 10 MB), and one condition over the contact's imported fields — membership status, preferred language, or tags. Values are chosen from checkboxes showing what actually appears in that campaign's contacts, so a rule can't be written against a value that isn't there.
>
> Recordings are evaluated top to bottom when a volunteer drops a voicemail, and the first matching one plays. Every campaign needs a **default** recording — shown last, labelled "Everyone else" — which is where contacts that match no rule go, including contacts with no membership status recorded. The default can't be deleted while conditional recordings exist.
>
> Place a staging call to a real mobile voicemail box after every replacement and listen through to the end. Do this once per recording, not once per campaign.

In the "Replace the voicemail" section, change "Upload a new MP3 from that campaign's settings page" to "Use **Replace MP3** on the recording you want to change, from that campaign's settings page". Leave the sentence about fresh signed URLs — it is still accurate.

In the test-coverage paragraph near the end, add conditional voicemail selection to the list of what the suite covers.

- [ ] **Step 9: Run the full suite**

Run: `npx vitest run --exclude '**/node_modules/**' --exclude '.claude/**' && npm run lint && npm run typecheck`

Expected: tests and lint PASS, with no remaining references to `hasCampaignVoicemail`,
`uploadCampaignVoicemail`, or `createCampaignVoicemailSignedUrl` anywhere in `src/`.

`npm run typecheck` is expected to report errors in exactly ONE file:
`scripts/new-campaign.ts`, which is the repository owner's uncommitted,
untracked work-in-progress and is deliberately out of scope (it calls the removed
`voicemailObjectPath`). Every other file must be clean. If any other file reports an
error, that is a real failure.

- [ ] **Step 10: Commit**

```bash
git add -A src/components src/app/admin src/test README.md
git commit -m "feat: manage conditional voicemail recordings from campaign settings"
```

---

## Manual verification

Automated tests don't cover Twilio or Supabase Storage. After Task 9, before merging:

- [ ] Create a second recording on a staging campaign with the rule `Membership status is one of Current (Voting), Current (Non-Voting), New (Non-Voting)`.
- [ ] Confirm the default row still plays the campaign's original MP3 — this is the legacy-path case, and nothing should have moved in Storage.
- [ ] Call a contact whose `member_status` is `Current (Voting)`, reach voicemail, drop it, and confirm the member recording plays to the end.
- [ ] Call a contact whose `member_status` is `Expired (Non-Voting)` and confirm the default recording plays.
- [ ] Confirm `call_audit` shows `voicemail_state` reaching `completed` for both.
- [ ] Delete the conditional recording and confirm its object disappears from the bucket while the default's object stays.
