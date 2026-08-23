# Campaigns — Design

## Summary

Introduce campaigns as a first-class concept. Today the whole app is implicitly
a single campaign: one shared volunteer password (`DIALER_PASSWORD`), one
contacts table, one voicemail file, one call script. This design makes each of
those per-campaign, lets multiple campaigns run side by side in the same
deployment, and gives designated admins ("owners") control over their own
campaign's settings while a super-admin can manage all of them.

Tutorial (`/tutorial`) and the mic/speaker test (`/test-call`) stay exactly as
they are — fully generic onboarding, not tied to any campaign.

## Goals

- A campaign has: name, one or more owner-admins, a volunteer sign-in
  password, a call script, a voicemail recording, and a contact list.
- A volunteer signs into a specific campaign via that campaign's own shared
  password (no separate campaign picker screen).
- An owner-admin manages only the campaign(s) they own; a super-admin manages
  all campaigns and creates new ones.
- Existing production data (contacts, call history, feedback) survives the
  cutover, reassigned to a single backfilled campaign.

## Non-goals (future configuration)

Explicitly out of scope for this pass, called out so they aren't assumed:

- Per-campaign Twilio number or concurrency cap (`MAX_CONCURRENT_CALLS`) —
  both stay global.
- Contact-list CSV upload via the admin UI — stays a CLI script.
- Admins/owners placing calls through `/dialer` — admin accounts are
  back-office only; to dial, sign in again with a campaign's volunteer
  password like any volunteer.
- Owners self-managing their own co-owner list — only super-admins add/remove
  owners on a campaign.

## Data model

### `campaigns`

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `name` | text not null | |
| `slug` | text unique not null | url/CLI-friendly, auto-derived from name, editable |
| `volunteer_password_hash` | text not null | same `scrypt:<salt>:<hash>` scheme as `admins.password_hash` |
| `call_script` | text not null default `''` | rendered as Markdown in the dialer |
| `is_active` | boolean not null default true | soft-archive; excluded from login password matching when false |
| `created_at`, `updated_at` | timestamptz | |

No `voicemail` column. A campaign's voicemail file, if any, is always stored
at the deterministic storage key `{campaign_id}.mp3` inside the existing
`voicemail` bucket — "has a voicemail" is answered by checking storage
directly (a signed-URL/list call) rather than a DB field that could drift out
of sync with what's actually uploaded.

### `campaign_owners`

Many-to-many join between campaigns and admins.

| column | type | notes |
|---|---|---|
| `campaign_id` | uuid references `campaigns(id)` | |
| `admin_id` | uuid references `admins(id)` | |
| `created_at` | timestamptz | |

Primary key `(campaign_id, admin_id)`. A campaign can have multiple owners; an
admin can own multiple campaigns.

### `admins`

Add `is_super_admin boolean not null default false`. A super-admin can manage
every campaign (bypassing `campaign_owners`) and create new campaigns. Only
super-admins can add/remove rows in `campaign_owners`.

### `contacts`, `call_audit`, `contact_interactions`

Each gets `campaign_id uuid not null references campaigns(id)` (added
nullable first — see Migration below — then constrained `NOT NULL` once
backfilled).

`call_audit` and `contact_interactions` denormalize `campaign_id` directly
(not just derivable via a join through `contacts`) so per-campaign querying
and reporting doesn't require a join, matching the existing pattern where
`call_audit.destination_e164` is already copied from the contact rather than
looked up on read.

`contacts.qomon_id` stays globally unique — a given Qomon contact belongs to
exactly one campaign's list, not several.

The `contacts_available_idx` partial index becomes
`(campaign_id, contacted) where contacted = false`, since `claim_next_contact`
now filters by campaign first.

### RPC changes

- `claim_next_contact(p_campaign_id uuid, p_volunteer_name text)` — adds the
  campaign filter to the `where contacted = false` clause.
- `reserve_call_session(p_user_id, p_volunteer_name, p_contact_id, p_campaign_id, p_idempotency_key, p_global_call_limit)`
  — looks up the target contact's actual `campaign_id` and raises
  `CONTACT_CAMPAIGN_MISMATCH` if it doesn't match `p_campaign_id`, before
  reserving. This is defense in depth: even if a client passed an arbitrary
  `contactId` it didn't legitimately claim, it can't create a call session
  against a different campaign's contact than the one its session belongs to.
  The verified `campaign_id` is written onto the new `call_audit` row.

`submitInteraction` (app-layer service, not an RPC) derives `campaign_id` for
the new `contact_interactions` row from the contact's own row server-side —
never trusted from the client, same reasoning as above.

## Auth & session

`Session` gains `campaignId: string | null`:

- `role: "admin"` → always `campaignId: null`. Which campaigns an admin can
  touch is looked up live from `campaign_owners`/`is_super_admin` on every
  admin-page load, not baked into the token — so ownership changes (or
  promoting/demoting a super-admin) take effect without requiring re-login.
- `role: "volunteer"` → `campaignId` is required and fixed for the life of the
  session, since after login there's no way to re-derive which campaign a
  volunteer's password belonged to (only the hash is stored).

The signed session token format gains one segment for `campaignId` (empty for
admins). `signSessionToken`/`verifySessionToken` in `src/lib/auth/session.ts`
are updated accordingly; `verifySessionToken` now expects 6 dot-separated
parts instead of 5.

### Login resolution (`POST /api/auth/login`)

1. Name matches an `admins` row (case-insensitive, as today) → verify the
   submitted password against that admin's own `password_hash` →
   `role: "admin"`, `campaignId: null`.
2. Otherwise, check the submitted password against every **active**
   campaign's `volunteer_password_hash` (scrypt-verify in a loop, since
   hashes aren't directly comparable/indexable) → first match →
   `role: "volunteer"`, `campaignId` set to that campaign's id.
3. No match on either → reject with "Incorrect password." (unchanged copy).

This requires volunteer passwords to be unique among active campaigns, or
step 2 would be ambiguous about which campaign to sign into. Enforced at
write time: setting/changing a campaign's volunteer password (admin UI)
rejects a value that verifies against any other *active* campaign's existing
password hash, with a clear error.

`DIALER_PASSWORD` and `AuthConfig.dialerPassword` are removed entirely.
`AUTH_SESSION_SECRET` is unchanged.

## Admin UI

### `/admin`

- Non-admin session: unchanged "not authorized" treatment.
- Admin session: loads `is_super_admin` and the admin's owned campaigns
  (`campaign_owners`, or all campaigns if super-admin). Renders a list of
  accessible campaigns linking to `/admin/campaigns/[id]`.
- Super-admins additionally see a "Create campaign" form: name (slug
  auto-derived, editable), initial volunteer password, and a multi-select of
  admins as initial owners.
- The existing "change my own password" form (`AdminPasswordForm`) stays,
  unrelated to campaign scoping.

### `/admin/campaigns/[id]`

- Access: the signed-in admin must be a co-owner of this campaign, or a
  super-admin. Otherwise, the existing "not authorized" panel.
- Name (editable).
- Volunteer password: set/change form, write-only (never displays the
  current password) — available to owners and super-admins, per your
  clarification that admins should be able to set/update it.
- Call script: textarea, saved as Markdown, rendered live in the dialer via
  the same `react-markdown`/`remark-gfm` pipeline the call-script component
  now uses.
- Voicemail: shows whether a file exists at `{campaignId}.mp3` in the
  `voicemail` bucket, with a file input to upload/replace it (browser upload,
  per your decision).
- Contact list: read-only stats (total / contacted / remaining), with a note
  that import happens via `npm run import-contacts -- <campaign> file.csv`.
- Owners list: visible to everyone with access; add/remove controls visible
  only to super-admins.

## Volunteer flow & dialer scoping

`/dialer` becomes volunteer-only: `role !== "volunteer"` redirects away
(matching "admins don't dial"). Every route that currently threads
`user.name`/`user.id` through also threads `user.campaignId`:

- `POST /api/contacts/next` → `claimNextContact` scoped to the campaign.
- `POST /api/contacts/[id]/skip` → release scoped the same way.
- `POST /api/calls` → `reserve_call_session` call includes `campaign_id`.
- `POST /api/calls/[id]/voicemail` → builds the storage key as
  `${campaignId}.mp3` instead of the old fixed `config.voicemailObject`. If no
  object exists at that key, "Leave voicemail" is disabled/hidden in the
  dialer UI, and the API route returns a clear error if hit directly anyway.
- The `CallScript` component receives the signed-in volunteer's campaign's
  `call_script` (fetched server-side alongside the session) instead of the
  hardcoded `CALL_SCRIPT` constant.

`/tutorial` and `/test-call` are untouched — no campaign involved.

`MAX_CONCURRENT_CALLS` and the shared Twilio number remain global
configuration, not campaign-scoped, per Non-goals above.

## Scripts

- `scripts/import-contacts.ts` gains a required campaign argument (slug or
  id): `npm run import-contacts -- <campaign> path/to/file.csv`. All upserts
  in that run are scoped to the given campaign; `qomon_id` upsert conflict
  resolution is unchanged (still global uniqueness).
- `scripts/create-admin.ts` is unchanged — admins aren't campaign-scoped
  themselves.
- No `create-campaign` script — campaign creation goes through the admin UI
  once at least one super-admin exists (see Migration below for bootstrapping
  the first one).

## Migration & cutover plan

Real production data exists (imported contacts, call/feedback history) and
must survive. Cutover is staged:

1. **SQL migration** — create `campaigns` and `campaign_owners`; add
   `admins.is_super_admin`; add `campaign_id` as **nullable** to `contacts`,
   `call_audit`, `contact_interactions` with FKs; update
   `contacts_available_idx`; update `claim_next_contact` and
   `reserve_call_session` signatures (still tolerant of the transitional
   nullable `campaign_id` on old rows until backfilled).
2. **One-time backfill script**,
   `npm run backfill-campaign -- "Campaign Name" "Existing Admin Name"`:
   - Promotes the named existing admin to `is_super_admin = true` (bootstraps
     the first super-admin — required before the admin UI's campaign-creation
     form has anyone to use it).
   - Creates the campaign, hashing the **current** `DIALER_PASSWORD` env value
     as its initial `volunteer_password_hash`, so existing volunteers keep
     signing in with the same password through cutover with no relearning.
   - Adds that admin as the campaign's owner in `campaign_owners`.
   - Copies the existing voicemail object (read from the current
     `SUPABASE_VOICEMAIL_BUCKET`/`SUPABASE_VOICEMAIL_OBJECT` env config) to
     `{campaignId}.mp3` in the same bucket, so the existing recording carries
     over automatically.
   - Assigns every row with `campaign_id IS NULL` in `contacts`, `call_audit`,
     and `contact_interactions` to the new campaign's id.
3. **Follow-up SQL migration** — once the backfill has been run and verified
   (zero remaining `campaign_id IS NULL` rows), add the `NOT NULL`
   constraints on all three tables.
4. **README** — document the backfill script alongside the existing "add an
   admin" / "seed contacts" operational sections; remove the
   `DIALER_PASSWORD` documentation.

Deploy order: ship migration 1, run the backfill script once against
production, verify, ship migration 3 (NOT NULL) and the application code
together.

## Testing

Same style as the existing suite (Vitest; repository interfaces mocked in
service tests; domain logic tested directly):

- New `campaigns` domain/service unit tests (creation, password-uniqueness
  rejection, owner add/remove, slug derivation).
- `session.ts` token round-trip tests updated for the `campaignId` segment
  (present for volunteers, absent for admins).
- `auth-login.test.ts` updated for the new resolution order, including the
  case of two campaigns with colliding passwords being rejected at write time
  rather than causing ambiguous login.
- `contacts`/`calls` service tests updated for campaign scoping and the
  `CONTACT_CAMPAIGN_MISMATCH` defensive path.
- New component tests for the admin campaign-settings page and the dialer's
  disabled-voicemail-when-unset state.
- Real carrier calls, live storage, and 30-concurrency behavior stay manual,
  per the existing pilot checklist in the README — unchanged by this design.
