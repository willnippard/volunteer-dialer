# Conditional voicemails — Design

## Summary

A campaign has exactly one voicemail recording today. The object path is
derived, not stored — `voicemailObjectPath(campaignId)` returns
`${campaignId}.mp3` (`src/lib/campaigns/voicemail.ts`) — so the campaign-to-
recording relationship is hardcoded 1:1 with nowhere to hang a second
recording. This design replaces that with an ordered list of recordings per
campaign, each carrying one condition over the contact's own imported
fields, and picks the matching recording server-side at the moment the
volunteer drops a voicemail.

The immediate need is members vs. non-members: members hear one message,
lapsed and expired members hear another. That is two rows and one condition.
The model is general enough that the next rule — language, donor tier, a tag
— is a new row rather than a new migration.

## Goals

- A campaign can hold several voicemail recordings, each with a label and
  one condition over the contact.
- Selection happens server-side from the contact already attached to the
  call. No new Qomon API call, no per-contact lookup at dial time, and the
  browser never learns which recording played.
- Every campaign has a default recording that unmatched contacts fall to, so
  an unanticipated field value can never produce a *wrong* message. Stated as an
  invariant: **a campaign has either zero recordings, or exactly one default plus
  any number of rules — never rules without a default.** All three write operations
  enforce it. Creating a rule requires a default to already exist; deleting the
  default is refused while any other row exists; converting the default into a rule
  is always refused. Deleting the *sole* default stays allowed, because that returns
  the campaign to the legal zero-recordings state rather than to a rule-only one.
- Existing campaigns keep working untouched: their current recording becomes
  their default, with no storage-object migration and no backfill script.
- Rules are built from values that actually exist in the campaign's imported
  contacts, so a rule cannot be written against a typo that silently never
  fires.

## Non-goals

- **No AND across fields.** One condition per recording. `match_values` is
  an array, so OR-within-a-field ("status is any of these three") is
  covered; "member *and* French" is not. See "Upgrading to multiple
  conditions" for the migration that adds it when something needs it.
- **No numeric operators**, so no `total_donations` rules. `in`/`not_in`
  don't fit thresholds; that needs `gte`/`lt` added to the operator
  whitelist and a numeric input in the admin UI.
- **No `province`/`riding` rules in v1.** The schema whitelist and the admin
  picker both omit them — a checkbox list of 340 ridings is not the simple
  UI this admin page is built around. Adding them is a one-line constraint
  change plus a different value input.
- No handlebars/expression-language rule builder. An expression language
  means a parser, a validation story, a sandbox, and error messages a
  campaign admin has to interpret mid-shift. The structured condition row is
  the tractable version of that idea.
- No re-evaluation during playback. The recording is chosen once, when the
  drop is requested.
- No in-browser playback/preview of recordings in the admin UI — same as
  today, an owner uploads and verifies by placing a staging call.
- No translation of campaign-authored recording labels through the EN/FR
  toggle, consistent with call scripts and support-level labels
  (`2026-08-24-french-i18n-design.md`).
- No change to the volunteer's screen. The **Leave voicemail** button behaves
  exactly as it does today.

## Data model

### `campaign_voicemails` (new table)

```sql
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

  -- Deferrable so the admin UI can swap two rows' positions inside one
  -- transaction without tripping the constraint mid-statement.
  constraint campaign_voicemails_position_key
    unique (campaign_id, position) deferrable initially deferred
);

-- At most one default per campaign. Zero is legal and means "this campaign
-- has no voicemail configured", which is today's state for a new campaign.
create unique index campaign_voicemails_one_default_idx
  on public.campaign_voicemails (campaign_id)
  where match_field is null;

create trigger campaign_voicemails_set_updated_at
before update on public.campaign_voicemails
for each row execute function public.set_updated_at();

alter table public.campaign_voicemails enable row level security;
revoke all on table public.campaign_voicemails from anon, authenticated;
```

### Storage paths

`object_path` is **stored, not derived**. That is the whole reason no
storage migration is needed:

- Rows seeded from an existing campaign recording keep the legacy path
  `${campaignId}.mp3`.
- Every row created from here on gets `${campaignId}/${voicemailId}.mp3`.

The path keys on the **recording's** id, never on a condition. The MP3 is the
durable artifact; conditions are metadata that gets edited. Keying the object
on a condition would orphan the audio on every rule edit.

`voicemailObjectPath(campaignId)` is deleted. `hasCampaignVoicemail()` is
replaced by `listCampaignVoicemails(campaignId)`, which reads the rows and
cross-checks which objects actually exist with one storage `list()` on the
`${campaignId}/` prefix plus one root search for the legacy
`${campaignId}.mp3`. `uploadCampaignVoicemail` takes an explicit object path
instead of a campaign id.

Deleting a recording deletes its storage object in the same operation.

## Matching

### Fields and operators

| `match_field` | Contact column | Shape |
|---|---|---|
| `member_status` | `contacts.member_status` | nullable text |
| `preferred_language` | `contacts.preferred_language` | nullable text |
| `tags` | `contacts.tags` | `text[] not null default '{}'` |

Operators are `in` and `not_in`.

### Comparison rules

These are the details that decide whether a rule quietly misses contacts, so
they are specified rather than left to the implementation:

1. **Scalar fields** (`member_status`, `preferred_language`): compared
   case-insensitively on trimmed values.
2. **A NULL contact value never satisfies any condition** — not `in`, and
   *not* `not_in` either. A contact with no `member_status` (57 in
   production) falls through to the default rather than being swept into a
   `not_in` bucket by accident. This is deliberately asymmetric: the safe
   destination for an unknown value is always the default.
3. **`tags` is an array**, so `in` means "has at least one of these" and
   `not_in` means "has none of these". `tags` is never NULL; an empty array
   is a real value, and `not_in` *does* match it (a contact with no tags has
   none of the listed tags).
4. **`preferred_language` is normalised on both sides** before comparison,
   because the imported data is inconsistent — `en_US` (93.0%), `fr_CA`
   (2.9%), `en_CA` (1.3%), and a stray `English` (15 rows). Normalisation:
   lowercase and trim; a value starting with `en` becomes `en`; one starting
   with `fr` becomes `fr`; anything else stays as the lowercased value. Both
   the contact's value and each entry in `match_values` go through this, so
   a rule stored as `en_US` and a rule stored as `en` behave identically.
   No other field is normalised beyond trim + case folding.

### Selection

A pure function in `src/lib/campaigns/voicemail-rules.ts`, with no I/O so it
carries the bulk of the test coverage:

```ts
export interface CampaignVoicemail {
  id: string;
  campaignId: string;
  label: string;
  objectPath: string;
  position: number;
  matchField: "member_status" | "preferred_language" | "tags" | null;
  matchOperator: "in" | "not_in" | null;
  matchValues: string[] | null;
}

export interface VoicemailMatchContext {
  memberStatus: string | null;
  preferredLanguage: string | null;
  tags: string[];
}

export function selectVoicemail(
  contact: VoicemailMatchContext,
  voicemails: readonly CampaignVoicemail[],
): CampaignVoicemail | null;
```

Algorithm:

1. Sort by `position` ascending (defensively — the caller also orders).
2. Walk the conditional rows (`matchField !== null`) in order; return the
   first whose condition matches.
3. If none match, return the default row (`matchField === null`) if there is
   one.
4. Otherwise return `null`, which the caller turns into a refused drop.

Note that **the default row's `position` carries no meaning for selection** —
step 2 walks only the conditional rows, and step 3 reaches for the default
regardless of where it sits. The seed below puts it at position 0 for
convenience; the admin UI always renders it last. Only the ordering of
conditional rows relative to each other is load-bearing, and only when two of
them can match the same contact. A new recording is created at
`max(position) + 1` within its campaign.

`VoicemailMatchContext` is deliberately the three matchable fields and
nothing else, so the selection function can't grow a dependency on the full
`Contact` (and on its phone number, which must not spread).

## Volunteer flow

### `leaveVoicemailOwnedCall` takes a TwiML factory

`src/lib/calls/service.ts:138` currently accepts a prebuilt `twiml: string`,
which forces the caller to know the recording before the call session has
been loaded and ownership-checked. The input becomes:

```ts
input: { id: string; userId: string; twiml: (session: CallSession) => Promise<string> }
```

The factory runs after `claimVoicemail` and after the `recipientCallSid`
check, immediately before `voice.redirectCall`. That ordering matters: the
ownership check happens before we read any contact data, and the factory gets
the verified session — which already carries `contactId`
(`src/lib/calls/domain.ts:55`) — so there is no second fetch of the call.

**If the factory throws**, the call transitions back to `active` with
`voicemailState: 'failed'`, exactly as the `redirectCall` failure path
already does (`service.ts:158-161`). `claimVoicemail` has already moved
state by that point, so without this the call would be stranded in
`voicemail_requested`.

### The drop route

`src/app/api/calls/[id]/voicemail/route.ts` passes a factory that:

1. Reads the contact's match context via a new
   `SupabaseContactRepository.getVoicemailMatchContext(contactId)` returning
   the three matchable fields (plus `campaignId` for the assertion below).
2. Asserts the contact's `campaign_id` equals the session's
   `user.campaignId`, throwing if not. The claim flow already guarantees
   this; the assertion is defence in depth and matches the existing
   contact-privacy posture.
3. Lists the campaign's voicemails and calls `selectVoicemail`.
4. Throws `"Voicemail media is unavailable"` when the selection is `null` or
   the signed URL can't be created — today's behaviour for a campaign with
   no recording.
5. Otherwise signs the selected row's `object_path` and returns
   `voicemailTwiml(signedUrl, completionUrl)`.

No client change. The response shape is unchanged, and the volunteer's page
never learns which recording was chosen.

## Admin UI

The **Voicemail** section of `/admin/campaigns/[id]` becomes a list instead
of a single upload form. `CampaignVoicemailForm` is replaced by
`CampaignVoicemailList`.

Each row shows: the label, a plain-English summary of its condition
("Membership status is one of Current (Voting), Current (Non-Voting), New
(Non-Voting)" / "Everyone else"), whether an MP3 is actually present,
**Replace MP3**, ▲/▼, and **Delete**. The default row is pinned last and
renders its condition as "Everyone else".

Adding a recording asks for three things: a label, a field (Membership
status / Preferred language / Tags / "Everyone else"), and the values.

**Values are chosen from checkboxes, not typed.** The server computes the
distinct values present in *that campaign's* contacts (a `distinct
member_status`, `distinct preferred_language`, or `unnest(tags)` query
scoped by `campaign_id`) and the UI renders them as a checkbox list. A value
that isn't in the campaign's data isn't offered, because a rule on it could
never fire. This is both simpler than a text input and harder to get wrong —
it's what removes the typo failure mode entirely.

Two guardrails, surfaced as ordinary form errors rather than constraint
violations:

- A campaign cannot have two defaults (enforced by the partial unique index;
  the UI only offers "Everyone else" when there isn't one).
- The default cannot be deleted while any conditional recording exists — it
  is the destination for every unmatched contact. It can be deleted when it
  is the last row, which returns the campaign to "no voicemail configured".

New routes under `/api/admin/campaigns/[id]/voicemails`: `POST` (create,
multipart with the MP3), `PATCH /[voicemailId]` (rename, edit condition,
replace MP3), `DELETE /[voicemailId]`, and
`POST /[voicemailId]/move` taking `{ direction: "up" | "down" }`. All go
through `getManagedCampaign` for authorisation, as the current upload route
does.

Reordering is its own route rather than a `position` field on `PATCH`
because it is inherently a two-row operation: it swaps the row with its
adjacent conditional sibling, and both `UPDATE`s must land in one
transaction for the deferred unique constraint to hold. A Postgres function
(`move_campaign_voicemail(p_id uuid, p_direction text)`, `security definer`,
granted to `service_role`) does the swap, matching how `claim_next_contact`
and `reserve_call_session` already encapsulate multi-row invariants.

## Migration

`supabase/migrations/20260915000000_add_campaign_voicemails.sql`:

1. Create the table, indexes, and trigger above.
2. Seed one default row per existing campaign:

```sql
insert into public.campaign_voicemails (campaign_id, label, object_path, position)
select id, 'Default', id::text || '.mp3', 0 from public.campaigns;
```

Seeding is unconditional and does not check whether the storage object
exists, because SQL can't see storage. A campaign that never had a recording
gets a row pointing at a path with nothing behind it —
`listCampaignVoicemails` reports it as "no MP3 uploaded", and a drop against
it refuses with "Voicemail media is unavailable", which is exactly today's
behaviour for that campaign. Uploading through the row writes to that same
legacy path.

No storage objects move, and no backfill script runs. Because every existing
`${campaignId}.mp3` stays exactly where it is, reverting is
`drop table public.campaign_voicemails` alongside the code revert, with
nothing to restore in storage and no data to reconcile.

### Upgrading to multiple conditions

When something needs AND-across-fields, the change is additive and
`selectVoicemail`'s signature does not move:

1. Create `campaign_voicemail_conditions (id, voicemail_id, field, operator, values)`.
2. `insert into campaign_voicemail_conditions select gen_random_uuid(), id,
   match_field, match_operator, match_values from campaign_voicemails
   where match_field is not null;`
3. Drop the three inline columns; a row is now the default iff it has no
   condition rows.
4. `selectVoicemail` ANDs a row's conditions instead of evaluating one.

## Testing

**`selectVoicemail` (pure, TDD, the bulk of the coverage):**

- First match wins when two rules both match, by `position`.
- A NULL `memberStatus` matches neither `in` nor `not_in`, and lands on the
  default.
- `tags` `in` matches on any overlap; `not_in` matches an empty array.
- Language normalisation: `en_US`, `en_CA`, and `English` all satisfy a rule
  written as `en`; `fr_CA` does not; NULL matches nothing.
- Case and whitespace insensitivity on scalar comparison.
- Falls to the default when no rule matches; returns `null` when there is no
  default and none match; returns `null` for an empty list.

**Service and route:**

- The TwiML factory is invoked only after the ownership claim succeeds.
- A throwing factory transitions the call back to `active` /
  `voicemailState: 'failed'` rather than stranding it in
  `voicemail_requested`.
- A contact belonging to another campaign is rejected.
- The signed URL is created for the *selected* row's `object_path`, verified
  for both a conditional row and the legacy-path default.

**Admin:**

- Create, rename, reorder, and delete recordings.
- Deleting the default is refused while conditional rows exist, and allowed
  when it is the last row.
- The value checkbox list offers only values present in that campaign's
  contacts.

**Existing tests** covering the current single-recording path are updated for
the factory signature and the new listing helper rather than deleted — the
default-only case is still the behaviour most campaigns will run.
