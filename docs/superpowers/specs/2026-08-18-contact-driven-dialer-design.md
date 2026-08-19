# Contact-Driven Dialer — Design Spec

Date: 2026-08-18
Status: Draft for review

## 1. Overview

Today the dialer requires a volunteer to type or paste a Canadian phone
number and dial it directly. This spec replaces that with a
contact-driven flow:

- Contacts (synced from Qomon) are stored locally with donation and
  membership context.
- Volunteers click **Next Contact** to get a randomly assigned,
  not-yet-contacted contact. They see name and context — never the
  phone number.
- Volunteers click **Call** to place the call. Hang up / mute / leave
  voicemail behave exactly as they do today.
- When the call ends, a required in-app feedback form (outcome, notes,
  support level) must be submitted before **Next Contact** unlocks
  again.
- Feedback submission writes to our own database immediately (source
  of truth) and is synced to Qomon in the background via its public
  API, without blocking the volunteer.
- Login gains a required "name" field (alongside the existing shared
  password) so submissions and calls can be attributed to a volunteer
  by name.
- A static, collapsible "call script" reminder is shown to the
  volunteer from the contact-review step through the end of the call.

## 2. Non-goals (out of scope for this spec)

- Live/scheduled Qomon → our-DB contact sync via API. Contacts are
  seeded via a one-off CSV import script for v1; a future spec can
  add polling/webhook-based sync (Qomon's docs mention a data
  synchronization/polling mechanism we can build against later).
- Structured "level of support" sync is included (see §8), and so is
  a small fixed set of outcome tags (§8.4), but any other two-way
  Qomon field sync (consents, custom fields, arbitrary tags) is out
  of scope.
- Per-volunteer Qomon API attribution. All Qomon-side interaction
  records will show as created by the single API-key identity; the
  volunteer's name is embedded in the interaction's comments text
  instead. Real per-volunteer identity lives only in our own database.
- Admin UI for managing contacts, reviewing interaction history, or
  configuring the call script. All of that is code/DB-level for v1.
- Retry/backoff tuning beyond "a cron job periodically retries
  unsynced rows" — no dead-letter UI, no alerting.

## 3. Data model

All new tables follow the existing migration conventions in
`supabase/migrations/` (RLS enabled, `SECURITY DEFINER` RPCs for
service-role-only writes where appropriate, consistent with
`call_audit`).

### 3.1 `contacts` (new)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid, pk | `gen_random_uuid()` |
| `qomon_id` | bigint, unique, not null | Qomon's own contact `id` — **this is the sole linking key between our `contacts` table and Qomon's**, required and unique on every row |
| `first_name` | text, not null | |
| `last_name` | text, not null | |
| `phone_e164` | text, not null | Same E.164 constraint pattern as `call_audit.destination_e164` |
| `total_donations` | numeric, not null default 0 | Imported value; not live-synced from Qomon transactions for v1 |
| `member_status` | text | Free-text import value (distinct from the Qomon-native "level of support" concept used in §8 — see note below) |
| `contacted` | boolean, not null default false | Set `true` at assignment time, not call-outcome time — see §4 |
| `contacted_at` | timestamptz | Assignment timestamp, not call timestamp — see §4 |
| `claimed_by` | text | Volunteer name that was assigned this contact; audit-only, not used for pool selection — see §4 |
| `claimed_at` | timestamptz | Assignment timestamp; audit-only — see §4 |
| `created_at` / `updated_at` | timestamptz | |

Note: `member_status` (a plain imported string, e.g. from a CSV column)
and Qomon's structured "level of support" (§8, synced back out to
Qomon per interaction) are two different things. `member_status` is
display-only context shown to the volunteer before calling;
"support level" is what the volunteer assesses *during* the call and
is what gets synced to Qomon's `status` field. This is worth
double-checking against your actual Qomon field naming once you're
looking at your space's config, but the spec keeps them distinct
because they serve different purposes (imported context vs.
call-outcome input).

Indexes: unique on `qomon_id`; partial index on `(contacted, claimed_by, claimed_at)` to make the claim RPC's selection fast.

**`qomon_id` vs. Qomon's `external_id`:** Qomon's own Contact schema
has two different id-like fields — `id` (their internal integer,
returned on every contact and required as the path param for the
Interactions API) and `external_id` (a free-text slot Qomon reserves
for *other* systems to store *their own* identifier on a Qomon
contact). Our `qomon_id` column maps to Qomon's `id`, **not**
`external_id` — this app doesn't use `external_id` at all. Every write
path that touches a contact (CSV import matching in §11, the
Interactions API call and the support-level `PATCH` in §8) keys off
`qomon_id`, so an incorrect or missing value here breaks that
contact's entire Qomon linkage, not just one feature.

### 3.2 `call_audit` (existing, altered)

- Add `contact_id uuid references contacts(id)`.
- Rename `volunteer_email` → `volunteer_name` (it already stores a
  hardcoded placeholder today, not a real email — fixing the name
  while touching this code). Update all reads/writes accordingly
  (`src/lib/calls/service.ts`, `src/lib/calls/supabase-repository.ts`).

### 3.3 `contact_interactions` (new)

The home-brew feedback form's data, and the durable record of every
call outcome (the "log the shite out of everything" table).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid, pk | |
| `contact_id` | uuid, not null, references `contacts(id)` | |
| `call_id` | uuid, references `call_audit(id)` | Nullable — a call could theoretically end before a `call_audit` row exists in edge-case failures, but the common path always has one |
| `volunteer_name` | text, not null | From the session |
| `outcome` | text, not null | Enum-checked at the DB level: `reached`, `voicemail`, `no_answer`, `wrong_number`, `do_not_call` |
| `notes` | text | Free text, optional |
| `support_level` | text | References a label from `qomon_support_levels` (§3.4); optional — a volunteer may not always be able to assess it |
| `created_at` | timestamptz, not null default now() | |

No auto-purge (unlike `call_audit`'s 90-day `pg_cron` purge) — this is
meaningful history, not ephemeral session state.

### 3.4 `qomon_support_levels` (new)

Local cache of Qomon's `GET /v1/forms/type/level_of_support` options,
so the feedback form's support-level choices always match what's
actually configured in the connected Qomon space instead of a
hardcoded guess.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid, pk | |
| `qomon_option_id` | bigint, not null | The id Qomon expects back in `contact.status[].id` |
| `label` | text, not null | Display label, and the value stored in `contact_interactions.support_level` |
| `is_active` | boolean, not null default true | Soft-disable if an option is removed upstream without losing history on old interactions |
| `synced_at` | timestamptz, not null | |

### 3.5 `qomon_sync_log` (new)

Append-only log of every attempt to push a `contact_interactions` row
to Qomon — two independent targets per interaction (§8).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid, pk | |
| `contact_interaction_id` | uuid, not null, references `contact_interactions(id)` | |
| `target` | text, not null | `interaction` \| `support_level` |
| `success` | boolean, not null | |
| `http_status` | integer | |
| `error_message` | text | |
| `attempted_at` | timestamptz, not null default now() | |

A retry is "needed" for a given `(contact_interaction_id, target)` pair
if there is no `success = true` row for it yet.

### 3.6 `qomon_interaction_tags` (new)

Local cache mapping our fixed outcome-tag labels (§8.4) to Qomon
interaction tag ids, so we reuse an existing Qomon tag instead of
creating a duplicate one on every sync (Qomon's interaction-write API
only dedupes tags by id, not by name — creating "by name" every time
would spam duplicate tags).

| Column | Type | Notes |
|---|---|---|
| `id` | uuid, pk | |
| `qomon_tag_id` | bigint, not null | |
| `label` | text, not null, unique | One of the five fixed labels in §8.4 |
| `created_at` | timestamptz, not null default now() | |

Populated lazily: the first time a given label is needed and isn't
cached, check Qomon's existing tags (`GET .../interactions/tags`) for
a name match; if still not found, create it
(`POST .../interactions/tags`) and cache the returned id. After the
first sync of each outcome type, every subsequent sync is a cache hit.

## 4. Contact claim & lifecycle

**`contacted` is set at claim time, not at outcome time.** A contact
is marked `contacted = true` — permanently removed from the pool — the
moment it's handed out via "Next Contact," before the volunteer has
clicked "Call" or the call has happened at all. This is a deliberate,
asymmetric choice: it's cheap to under-call (a volunteer closes the
tab after seeing a contact but before dialing, and that contact just
never gets called this round) but expensive to accidentally re-call
or double-process someone. And recovery cost is asymmetric too — if
our local pool state ends up wrong, we can always regenerate a fresh
call list by re-filtering from Qomon; there is no equivalent undo if
a mistake gets pushed *to* Qomon. So the two are kept strictly
separate: this local, immediate, one-way `contacted` flag exists only
to drive pool selection and is never itself synced to Qomon. Only real,
volunteer-confirmed call outcomes ever reach Qomon, via the
`contact_interactions` → sync path in §8, which is unaffected by this
section and still only fires on actual feedback submission.

One consequence: `contacted = true` does **not** mean "this person was
successfully reached" — it means "this contact has been assigned and
removed from rotation." Whether a call ever actually happened, and
what the outcome was, is recorded separately in `contact_interactions`
(§3.3), which may not exist at all for a contact that's `contacted`
(e.g. the volunteer never dialed). `contacted_at` reflects assignment
time, not call time — call time lives on `contact_interactions.created_at`.

A new `claim_next_contact(volunteer_name text)` RPC, `SECURITY DEFINER`
like `reserve_call_session`, using `SELECT ... FOR UPDATE SKIP LOCKED`
(still needed to prevent two volunteers racing on the same row in the
brief window between selection and update — the lock isn't about
timeouts, just concurrency):

```sql
select id from contacts
where contacted = false
order by random()
limit 1
for update skip locked;
```

On match: set `contacted = true`, `contacted_at = now()`,
`claimed_by = volunteer_name`, `claimed_at = now()`, return the row.
On no match: return null (client shows "no contacts available" state).

There is no stale-claim timeout and no path back into the pool — once
`contacted = true`, a row never becomes selectable again in this app.
`claimed_by`/`claimed_at` are kept purely as an audit trail (which
volunteer was assigned this contact and when — useful for spotting
which assignments never produced a `contact_interactions` row), not as
part of the selection logic. No "skip this contact" or reset action
exists in this spec (matches §2's no-admin-UI non-goal); if the pool
ever needs to be reopened, that's a re-import from Qomon, not an
in-app action.

## 5. Call flow changes

**State machine (client-side, in `dialer.tsx`):**

```
idle → (click "Next Contact") → reviewing contact
reviewing contact → (click "Call") → in call (existing call state machine)
in call → (terminal status) → feedback required
feedback required → (submit) → idle
```

- **`idle`**: "Next Contact" button. Disabled/loading while claiming.
- **`reviewing contact`**: card showing first name, last name, total
  donations, member status. No phone number, no Qomon ID rendered.
  Collapsible "Call Script" section (§6) visible here. "Call" button.
- **`in call`**: unchanged from today — mute, leave voicemail, hang up,
  elapsed timer, status polling. Call script stays visible/collapsible.
- **`feedback required`**: the call's controls are gone; the feedback
  form (§7) renders. "Next Contact" is not shown/enabled until submit
  succeeds.

**API changes:**

- `POST /api/contacts/next` (new) — calls `claim_next_contact`,
  returns `{ id, firstName, lastName, totalDonations, memberStatus }`
  or `204`/`{ available: false }` if none available.
- `POST /api/calls` (changed) — body becomes
  `{ contactId, idempotencyKey }` instead of
  `{ destination, idempotencyKey }`. Server resolves `phone_e164` from
  `contacts` server-side via `contactId`; the phone number never
  reaches the client at any point (extending the existing pattern
  where `publicCall()` already omits `destination` from responses).
  `createCallSession` takes `contactId` and stores it on the
  `call_audit` row.
- `POST /api/contacts/:id/interactions` (new) — body
  `{ outcome, notes?, supportLevel?, callId? }`. Validates `outcome`
  against the fixed enum and `supportLevel` (if present) against
  active `qomon_support_levels` labels, then inserts
  `contact_interactions`. Does **not** touch `contacts.contacted` or
  the claim fields — per §4, those are already set at "Next Contact"
  time, well before this call. Kicks off an inline best-effort Qomon
  sync attempt (§8) but responds success to the client regardless of
  that outcome — the client only waits on our own DB write.
- `GET /api/contacts/support-levels` (new) — returns active
  `qomon_support_levels` rows for the feedback form dropdown.

Hang up / voicemail / dial / token routes are unchanged except that
`hangUpOwnedCall` etc. no longer need `destination` — nothing about
their internals changes.

## 6. Call script reminder

A static block of reminder text, hardcoded in code for v1 (e.g.
`src/lib/call-script.ts` exporting a plain string/markdown-ish
constant — no DB table, no admin editing). Rendered as a collapsible
(`<details>`-style) section, visible from `reviewing contact` through
`in call`. No per-contact or per-campaign variation in v1; swapping to
a DB-backed, admin-editable version is straightforward future work if
needed.

## 7. Feedback form

Required fields:
- **Outcome** — single-select, required: Reached / Left voicemail /
  No answer / Wrong number / Do not call.
- **Support level** — single-select, optional, options loaded from
  `GET /api/contacts/support-levels`.
- **Notes** — free text, optional.

Client-side: cannot submit without `outcome`. Server-side: same
validation, enforced regardless of client state (standard boundary
validation — this is a real trust boundary since it's the gate that
flips `contacted`).

## 8. Qomon integration

### 8.1 Access

Bearer-token REST API (not MCP — investigated and no reachable MCP
server exists in this environment; Qomon's public API is
straightforward enough not to need one). New server-only config in
`src/lib/config.ts` / `.env.example`:

- `QOMON_API_KEY` — bearer token, `Authorization: Bearer <key>`.
- `QOMON_API_BASE_URL` — default `https://incoming.qomon.app`
  (documented US alternative `https://incoming-us.qomon.app`).

### 8.2 Client abstraction

`src/lib/qomon/client.ts` — a small interface:

```ts
interface QomonClient {
  logInteraction(qomonContactId: number, input: {
    outcome: string; notes?: string; volunteerName: string;
    occurredAt: Date; tagId: number;
  }): Promise<void>;
  updateSupportLevel(qomonContactId: number, qomonOptionId: number): Promise<void>;
  listSupportLevels(): Promise<{ id: number; label: string }[]>;
  findOrCreateTag(label: string): Promise<{ id: number }>;
}
```

Implementation calls:
- `logInteraction` → `POST /v1/contacts/{qomonContactId}/interactions`
  with `type: "call"`, `sub_type: "outgoing"`, `date_of_event`,
  `title: outcome`, `comments: "Volunteer: {name}\n\n{notes}"`,
  `tags: [{ id: tagId }]`.
- `updateSupportLevel` → `PATCH /contacts/{qomonContactId}` with the
  contact write schema's `status` field set to
  `[{ id: qomonOptionId }]`. (Chosen over the async `upsert` endpoint
  specifically because it's synchronous — we get an immediate
  success/failure to log, which matters more here than the lower
  rate-limit cost, and volume at volunteer-call-center scale is well
  within the 10 req/s bucket even at 5 tokens/request.)
- `listSupportLevels` → `GET /v1/forms/type/level_of_support`, used
  only by the periodic cache-refresh job (§8.3), not per-request.
- `findOrCreateTag` → `GET .../interactions/tags` (name match) then
  `POST .../interactions/tags` if not found. Used only when resolving
  a §3.6 cache miss, not per-request.

### 8.3 Sync flow

On `POST /api/contacts/:id/interactions` success (our own DB write
committed):
1. Resolve the outcome's tag id from `qomon_interaction_tags` (§3.6),
   calling `findOrCreateTag` on a cache miss.
2. Fire-and-log `logInteraction(...)` with that tag id. Record the
   attempt (success or failure) in `qomon_sync_log` with
   `target = 'interaction'`.
3. If `supportLevel` was submitted, look up its `qomon_option_id` from
   `qomon_support_levels` and fire-and-log `updateSupportLevel(...)`,
   recorded with `target = 'support_level'`.

If tag resolution itself fails (e.g. Qomon unreachable), the
interaction sync attempt is logged as a failure for `target =
'interaction'` and picked up by the same retry cron as any other
failure — no separate failure mode to handle.

Both calls are awaited server-side but their failure does **not**
fail the request — the client already got its success response for
the DB write, per the earlier "don't block" decision. A Vercel Cron
job hits `POST /api/qomon/sync` (new, cron-secret-protected like other
Vercel Cron patterns) periodically (proposal: every 5 minutes),
which finds `contact_interactions` rows missing a successful
`qomon_sync_log` row for either target and retries them, logging each
attempt.

`qomon_support_levels` itself is refreshed by the same cron endpoint
(or a separate one) calling `listSupportLevels()` and upserting by
`qomon_option_id`, marking any option no longer returned as
`is_active = false` (never deleted, to preserve history on old
interactions that reference the label).

### 8.4 Outcome → tag mapping

Every synced interaction carries exactly one tag, fixed by outcome:

| `outcome` | Qomon tag label |
|---|---|
| `reached` | `contacted` |
| `voicemail` | `left voicemail` |
| `no_answer` | `contacted - no response` |
| `wrong_number` | `wrong number` |
| `do_not_call` | `do not call` |

`wrong_number` and `do_not_call` get their own distinct tags rather
than being folded into the generic "no response" bucket — lumping
`do_not_call` in with "no response" specifically risked someone
calling that contact again, which matters enough to keep separate.

## 9. Auth: name field

`src/components/password-form.tsx` gains a required "Name" text
input alongside the existing password field. `POST /api/auth/login`
(`src/app/api/auth/login/route.ts`) validates both the shared
password (unchanged, `DIALER_PASSWORD` via `timingSafeStringEqual`)
and a non-empty, trimmed name.

`createSessionToken()` (`src/lib/auth/session.ts`) extends its signed
payload from `{ sessionId, expiresAtMs }` to
`{ sessionId, name, expiresAtMs }`. `Session` becomes
`{ id: string; name: string }`. `getSession()`/`requireSession()`
decode and verify the same as today (HMAC signature over the whole
payload — no schema migration needed since sessions are stateless
cookies, not DB rows; existing logged-in sessions simply expire
naturally within their existing 30-day window and re-login picks up
the new form).

This `name` flows into `call_audit.volunteer_name` (§3.2) and
`contact_interactions.volunteer_name` (§3.3).

## 10. Logging / observability

Every new write path lands in a durable table, consistent with how
`call_audit` already works, rather than relying on ephemeral console
logs:

- Contact claims/releases: implicit in `contacts.claimed_by` +
  `claimed_at` transitions; if a fuller claim history log turns out
  to be needed (e.g. to debug volunteers fighting over contacts),
  that's a small additive table, not designed in detail here since no
  concrete need has surfaced yet.
- Every interaction: `contact_interactions`, never purged.
- Every Qomon sync attempt: `qomon_sync_log`, append-only, never
  purged.
- Login: out of scope to add a dedicated login-audit table unless you
  want one — flag if so; not requested explicitly.

`call_audit`'s existing 90-day `pg_cron` purge is untouched and
continues to apply only to that table.

No Supabase plan changes are part of this spec — noted as a deploy-time
consideration if/when storage or row-count limits are actually hit.

## 11. Contact seeding

`scripts/import-contacts.ts` stays a developer-run script (no in-app
upload UI — keeps the auth surface unchanged), but made easy to
invoke:

- Run as `npm run import-contacts -- path/to/file.csv`, reading
  `SUPABASE_SERVICE_ROLE_KEY` from the environment the same way other
  scripts/config in this repo already do (`src/lib/config.ts`
  pattern) — no extra flags to memorize.
- Expected CSV columns:
  `qomon_id,first_name,last_name,phone,total_donations,member_status`.
  Header row required; column order doesn't matter (matched by name).
- Upserts into `contacts` by `qomon_id`. Phone numbers are normalized
  through the existing `normalizeCanadianNumber` (reused from
  `src/lib/phone.ts`) before insert, same validation as call
  destinations get today.
- Row-level errors (bad phone number, missing required column, etc.)
  are reported per-row and skipped rather than aborting the whole
  import, so one bad row in a large export doesn't block the rest.
- Prints a summary on completion: rows added, rows updated, rows
  skipped with reasons.

Live Qomon API/polling-based sync is explicitly out of scope (§2).

## 12. Testing

Following the existing `vitest` + `@testing-library/react` patterns:

- `claim_next_contact` RPC behavior (available/none-available/stale
  claim reclaim) — either via a lightweight repository-level test
  against the RPC or, if that's impractical without a live Postgres
  instance in CI, a unit test of the service-layer function that calls
  it, with the repository mocked (matching how `call-service.test.ts`
  already isolates `service.ts` from `supabase-repository.ts`).
- `contact_interactions` validation logic (outcome enum, required
  fields) at the service layer.
- `QomonClient` — unit tests against a mocked HTTP layer (request
  shape, error handling), no live Qomon calls in CI. Include the
  outcome→tag mapping (§8.4) and the `findOrCreateTag` cache-hit vs.
  cache-miss paths.
- Dialer component: new states (`reviewing contact`,
  `feedback required`) added to the existing `dialer.test.tsx`
  patterns — asserting the phone number is never rendered anywhere in
  the DOM at any state is a good explicit regression test given that's
  a hard privacy requirement here, not just a nice-to-have.
- Login: name-field requirement, session payload round-trip.

## 13. Open items to confirm during implementation

These don't block writing the implementation plan, but should be
double-checked against the live Qomon account/docs while building:

- Exact request body shape for `PATCH /contacts/{id}` (the "update
  contact by ID" endpoint) — confirmed the contact write schema exists
  via the `upsert` endpoint's docs, but the by-ID update endpoint's own
  page wasn't fetched in detail.
- Exact paths/request shape for the list/create interaction-tag
  endpoints (`GET`/`POST .../interactions/tags`, referenced in §3.6 /
  §8.2 from the docs index but not fetched in detail).
- Whether `member_status` (imported, display-only) should eventually
  be sourced from a different Qomon field than "level of support" —
  flagged in §3.1, needs a look at what's actually populated in your
  Qomon space's contact records.
