# Organizations — Design

## Summary

Add organizations as the tenant above campaigns. Today the deployment is one
implicit organization: one Qomon key, one Twilio account and number, one set
of admins who own campaigns, and volunteers who are nothing more than a typed
name. This design lets several organizations run side by side, each with its
own campaigns, staff, volunteers, and Qomon/Twilio credentials, while the
platform owner keeps consolidated Twilio billing with per-organization
chargeback tracking.

It also gives volunteers a persistent identity (a `volunteers` row) so their
work can be attributed reliably across sessions — the prerequisite for the
texting work that follows, where a reply has to route back to a named person.

This is the first of several sub-projects on the roadmap:

1. Phone-bank hygiene (separate short design)
2. **Organizations, roles, and volunteer records (this spec)**
3. Messaging foundation (Twilio messaging per org, messages tables, opt-out via Qomon)
4. Text blasts
5. Two-way text conversations
6. Real authentication

## Goals

- A platform super-admin creates organizations and sets each one's Qomon and
  Twilio credentials.
- Two organizations may hold the same Qomon key and are still treated as fully
  separate organizations.
- Each organization has staff with one of two roles — org admin or organizer —
  and four org-wide permission flags.
- Volunteers keep signing in with name + campaign password, but each sign-in
  resolves to a stable `volunteers` row, and the sign-in flow actively steers
  people back to the name they used before.
- Campaigns can optionally require a roster: volunteers pick their name from a
  list organizers maintain.
- Every call carries its organization, campaign, volunteer, and Twilio price,
  so cost can be reported per campaign and per organization.
- No cross-organization data access through any route or SQL function.
- Existing production data survives, moved into a default organization, with
  no outage window during the cutover.

## Non-goals

- Texting of any kind (permission flags are stored now, enforced by later specs).
- Real authentication (email, magic links, Supabase Auth) and Postgres RLS.
- Generalizing event check-in — it is attached to the default organization and
  otherwise untouched.
- Contact import from the admin UI — stays a CLI script, now taking an org and
  campaign.
- Translating the admin pages.
- Per-campaign permission grants.
- Per-organization concurrency caps — `MAX_CONCURRENT_CALLS` stays global.
- Volunteers self-requesting to join a roster.

## Roles and permissions

| Role | Signs in with | Scope |
|---|---|---|
| Super admin | own name + password | Platform-wide. Creates organizations, sets integration credentials, can act in any organization. |
| Org admin | own name + password | Everything inside their organization, including creating campaigns and managing staff and permissions. |
| Organizer | own name + password | Everything inside their organization except managing staff/permissions and creating campaigns; gated actions require the matching permission flag. |
| Volunteer | name + campaign password | Only the volunteer tools for the campaign they signed into. |

Permission flags, granted org-wide by org admins to organizers (org admins and
super admins implicitly hold all four):

| Flag | Gates |
|---|---|
| `texting_access` | Texting campaigns and inbox (enforced from spec 3 onward) |
| `texting_send` | The SEND TO ALL action (enforced from spec 4 onward) |
| `phonebank_settings` | Editing a phone bank's name, volunteer password, script, voicemail, call order, callbacks |
| `phonebank_launch` | Opening/closing a phone bank to volunteers (`campaigns.is_active`) and loading/refreshing its contact list |

Ungated for any organizer: viewing campaigns and stats, managing a campaign's
roster, viewing and merging volunteers.

Staff are back-office only, as today — to dial, sign in with a campaign
password like any volunteer.

## Tenancy enforcement

Application-layer scoping, with organization checks repeated inside SQL
functions:

- Every server route resolves its session to an organization before touching
  data. Repository functions take an explicit `orgId` and include it in every
  query; there is no repository method that reads tenant data without one.
- SQL functions that touch tenant data (`claim_next_contact`,
  `reserve_call_session`, `campaign_contact_stats`, and the new volunteer
  functions) take `p_org_id` and raise if the campaign/contact/volunteer
  belongs to a different organization.
- The service-role key and the "all access revoked" table grants stay as they
  are. Postgres RLS is deferred to the real-authentication spec.

## Data model

### `organizations` (new)

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `name` | text not null | |
| `slug` | text unique not null | used by CLI scripts |
| `qomon_api_key_enc` | text | AES-256-GCM ciphertext; null falls back to env only for the default org |
| `qomon_base_url` | text | null → `incoming.qomon.app` |
| `twilio_account_sid` | text | the org's subaccount SID |
| `twilio_auth_token_enc` | text | needed to validate webhook signatures for this subaccount |
| `twilio_api_key_sid` | text | |
| `twilio_api_key_secret_enc` | text | |
| `twilio_twiml_app_sid` | text | |
| `twilio_phone_number` | text | E.164 |
| `is_default` | boolean not null default false | partial unique index: at most one true |
| `created_at`, `updated_at` | timestamptz | |

Encrypted columns are written and read only by `src/lib/organizations/secrets.ts`
using AES-256-GCM with the `ORG_SECRETS_KEY` env var (32 random bytes, hex).
Format: `v1:<iv hex>:<tag hex>:<ciphertext hex>`. Secrets never leave the
server; the admin UI shows only "set · ends in …xxxx".

For the default organization only, any null credential falls back to today's
env vars (`QOMON_API_KEY`, `TWILIO_*`), so the deployment keeps working before
credentials are moved into the table.

### Staff (the `admins` table)

| column | type | notes |
|---|---|---|
| `id` | uuid pk | existing `admins.id` values carried over |
| `name` | text not null | trimmed |
| `name_normalized` | text unique not null | platform-wide unique; sign-in looks staff up by name |
| `password_hash` | text not null | existing `scrypt:` scheme |
| `is_super_admin` | boolean not null default false | |
| `must_change_password` | boolean not null default false | set when an org admin creates the account with a temporary password |
| `created_at`, `updated_at` | timestamptz | |

The table keeps its name, `admins`; the code calls the concept "staff".
Migration A adds `must_change_password` to it. *(Changed during the build:
renaming the table while the previous release is live needs a compatibility
view, and writes through it -- including `create-admin`'s upsert -- are
fragile. The name is cosmetic, so it stays.)*

### `org_memberships` (new)

| column | type | notes |
|---|---|---|
| `staff_id` | uuid fk → staff, cascade | |
| `org_id` | uuid fk → organizations, cascade | |
| `role` | text check in (`org_admin`, `organizer`) | |
| `texting_access` | boolean not null default false | |
| `texting_send` | boolean not null default false | |
| `phonebank_settings` | boolean not null default false | |
| `phonebank_launch` | boolean not null default false | |
| primary key | (`staff_id`, `org_id`) | |

### `campaign_owners`

Dropped in Migration B. Management rights now come from the org role.

### `campaigns` (changed)

- `org_id uuid not null references organizations` (nullable until Migration B).
- `require_roster boolean not null default false`.
- Volunteer passwords must be unique across all active campaigns on the
  platform: setting a password (create or change) verifies it against every
  other active campaign's hash and rejects a match. Login already scans every
  campaign; without this, a duplicate password silently signs volunteers into
  whichever campaign matches first.

### `volunteers` (new)

| column | type | notes |
|---|---|---|
| `id` | uuid pk | |
| `org_id` | uuid fk → organizations, cascade | |
| `display_name` | text not null | trimmed, internal whitespace collapsed, original casing |
| `name_key` | text not null | normalized form (below) |
| `merged_into_id` | uuid fk → volunteers, null | non-null means this row is an alias |
| `created_at` | timestamptz | |
| `last_seen_at` | timestamptz | updated on each sign-in |
| unique | (`org_id`, `name_key`) | |
| index | gin (`name_key` gin_trgm_ops) | requires `pg_trgm` |

**Name normalization** (`src/lib/volunteers/name.ts`, the single implementation;
`name_key` is always computed in the app and stored):

1. Trim leading/trailing whitespace.
2. Collapse internal whitespace runs to a single space.
3. Unicode NFD, strip combining marks (accents).
4. Lowercase.

`display_name` applies steps 1–2 only. Empty after trimming is rejected.

**Aliases:** merging volunteer A into B sets `A.merged_into_id = B.id` and
re-points any rows already merged into A to B, so alias chains are always one
hop. Resolving a `name_key` that hits an alias returns the target.

### `campaign_volunteers` (new) — the roster

| column | type | notes |
|---|---|---|
| `campaign_id` | uuid fk → campaigns, cascade | |
| `volunteer_id` | uuid fk → volunteers, cascade | |
| `added_at` | timestamptz | |
| `added_by_staff_id` | uuid fk → staff, null | null when added by the volunteer's own sign-in |
| primary key | (`campaign_id`, `volunteer_id`) | |

In an open campaign, a successful sign-in adds the volunteer to the roster
automatically, so the roster doubles as "who has worked this campaign" and
seeds suggestions. In a roster campaign, only staff add entries.

### `contacts` (changed)

- Unique constraint changes from `qomon_id` to (`campaign_id`, `qomon_id`).
  The same person can now appear in several campaigns and organizations.
- `claimed_by` (free text) is kept; `claimed_by_volunteer_id uuid` is added and
  written by `claim_next_contact`; release/skip matches on the id.
- The import script drops its "already in another campaign, skip" rule.

### `call_audit` and `contact_interactions` (changed)

- `org_id uuid not null` on both (denormalized from campaign for direct
  scoping and cost rollups).
- `volunteer_id uuid references volunteers` on both. `volunteer_name` stays as
  a snapshot of the name at the time.
- `call_audit.price numeric(10,4)` and `call_audit.price_unit text`, filled
  from the recipient leg's `price`/`price_unit` once Twilio reports them. Twilio
  often posts the final status before the price is available, so the status
  webhook records the price when present and the call SID is stored for later
  backfill by the hygiene cron. Browser-leg cost is not tracked separately in
  this spec; the subaccount's Twilio usage report remains the billing source of
  truth.
- Merging volunteers re-points `volunteer_id` on both tables.

### `qomon_support_levels` and `qomon_interaction_tags` (changed)

- `org_id uuid not null`; uniqueness becomes (`org_id`, `qomon_option_id`) and
  (`org_id`, `label`) respectively. Support-level refresh and tag lookups run
  per organization with that organization's Qomon key.

### Event check-in tables

Gain `org_id`, backfilled to the default organization. No behavior change.

## Twilio per organization

Each organization's calls run on its own Twilio subaccount: access tokens are
minted with the subaccount's API key and TwiML App, the recipient leg is
created through a client built from the subaccount's credentials, and the
caller ID is the subaccount's number. Subaccounts bill to the parent account,
so billing stays consolidated while Twilio's usage reports split cost by
organization.

Webhook signatures for subaccount calls are signed with the subaccount's auth
token, so every webhook URL the app hands Twilio carries the organization:
`/api/twilio/status?org=<orgId>` (likewise `browser`, `ringback`,
`voicemail-complete`). `validate-webhook.ts` loads that organization's auth
token and validates against it; an unknown or mismatched org fails validation.
The browser TwiML App's voice URL is configured per subaccount with its `org`
parameter.

`src/lib/twilio/client.ts` and `token.ts` change from env-reading singletons to
`getTwilioForOrg(orgId)`, cached per org per process.

## Sessions

The signed cookie format changes (everyone is signed out once at deploy):

- Staff: `sessionId`, `staffId`, `activeOrgId`, role `staff`, expiry.
- Volunteer: `sessionId`, `volunteerId`, `campaignId`, `orgId`, role
  `volunteer`, expiry.
- Event: unchanged apart from carrying the default `orgId`.

Staff are resolved by `staffId`, not by name, which fixes today's bug where
renaming an admin breaks their open sessions. `call_audit.user_id` stays the
per-login `sessionId` (one active call per login); attribution uses
`volunteer_id`.

Staff with several memberships switch organizations from the global nav
(`POST /api/admin/active-org`), which verifies membership — or super-admin —
and re-issues the cookie. A super admin may switch into any organization.

### Guards

`src/lib/auth/guards.ts` replaces `resolveAdminActor`:

- `requireStaff(session, { permission?, orgAdmin?, superAdmin? })` → returns
  `{ staff, orgId, role, permissions }` or throws 401/403. Org admins and super
  admins pass every permission check; organizers pass only flags they hold.
- `requireVolunteer(session)` → re-checks that the volunteer exists (following
  an alias to its target), the campaign is active and in the session's
  organization, and, for a roster campaign, that the volunteer is still on the
  roster.

Every existing admin and volunteer route moves onto these guards.

## Sign-in flow

One form, name + password, as today. `POST /api/auth/login`:

1. **Staff match** — trimmed, normalized name matches `staff.name_normalized`:
   check that staff member's password only (never falls back to campaign
   passwords). Success → staff session with `activeOrgId` set to their first
   membership (or the default org for a super admin with none). If
   `must_change_password`, redirect to the password page before anything else.
2. **Campaign match** — otherwise, find the active campaign whose volunteer
   password matches. No match → generic invalid-credentials error.
3. **Resolve the volunteer** within that campaign's organization:
   - `name_key` matches a volunteer (following aliases), and — for a roster
     campaign — that volunteer is on the roster → signed in.
   - Otherwise the response is
     `{ status: "choose-name", suggestions: [{ volunteerId, displayName }], allowNew }`:
     - Open campaign: up to 5 suggestions from the organization's volunteers
       by `pg_trgm` similarity ≥ 0.3, roster members first; `allowNew: true`.
     - Roster campaign: up to 5 closest roster members, and the client can
       fetch the full roster list (search box) with the same password;
       `allowNew: false`.
4. The client re-posts the same name + password plus either `volunteerId`
   (picked a suggestion; server re-verifies it belongs to the campaign's org
   and, for a roster campaign, is on the roster) or `createNew: true` (open
   campaigns only; creates the volunteer row and roster entry).

Volunteer names are only ever returned after a correct campaign password.
`last_seen_at` is updated on every successful sign-in.

**Remembered name:** after a successful volunteer sign-in the client stores
`{ campaignSlug → displayName }` and the most recent display name in
`localStorage` (wrapped in try/catch). The sign-in form pre-fills the most
recent name with a "Not you?" link that clears it.

## Admin UI

### `/platform` (super admin only)

- Organization list and create (name, slug).
- Per-organization integrations page: Qomon key and base URL; Twilio subaccount
  SID, auth token, API key SID/secret, TwiML App SID, phone number. Secret
  fields are write-only.
- Create an organization's first org admin (name + temporary password), or add
  an existing staff member to it.

### `/admin` (scoped to the active organization)

- **Org switcher** in the global nav for staff with more than one membership
  and for super admins.
- **Campaigns** — list for all staff; create for org admins and super admins.
- **People** (org admins only) — add staff (name + temporary password, sets
  `must_change_password`), add an existing staff member by name, set role,
  toggle the four permission flags, remove from the organization.
- **Volunteers** — list with last seen and campaigns worked; merge (pick the
  volunteer to keep, confirm on-page; no browser dialogs). Merging re-points
  history and keeps the merged name resolving to the kept volunteer.
- **Account** — own name and password, as today.

### `/admin/campaigns/[id]`

- Existing settings forms, gated by `phonebank_settings`.
- Active/closed switch, gated by `phonebank_launch`.
- **Roster** section: list, add by name (pick an existing org volunteer or
  create one), remove, and the "require roster" switch. Any organizer.
- Stats as today. The "owners" form is removed.

Forms a staff member lacks permission for render read-only with a short note
saying which permission is needed; the API enforces the same rule.

## Scripts

- `scripts/backfill-organizations.ts` (new, idempotent) — see Migration.
- `create-admin` becomes `create-staff`: `npm run create-staff -- "Name" "pw"
  [--super] [--org <slug> --role org_admin|organizer]`.
- `import-contacts` takes `<org-slug> <campaign-slug> <file>` and verifies the
  campaign belongs to the org.
- `new-campaign` takes `--org <slug>`.
- All keep the existing `--prod` targeting.

## Migration and cutover

Designed so the currently deployed app keeps working at every step, unlike the
campaigns cutover:

1. **Migration A** (additive only):
   - Enable `pg_trgm`.
   - Create `organizations`, `org_memberships`, `volunteers`,
     `campaign_volunteers`.
   - Add `admins.must_change_password`.
   - Add nullable `org_id` / `volunteer_id` / `claimed_by_volunteer_id` /
     `price` columns.
   - Add `campaigns.require_roster`.
   - Add `org_id` to the Qomon and event tables.
   - Stamp `org_id` on new calls and interactions by trigger, from the
     campaign, so rows the previous release writes are covered too.
   - Create the org-aware SQL functions **alongside** the old signatures.

   The contacts unique-constraint swap is *not* in part A: the previous
   release's import script upserts on `qomon_id`, so the swap ships in its own
   migration with the cutover release that changes the script.
2. **Backfill** — `npm run backfill-organizations -- "Org Name"` (idempotent):
   - Create the default organization. *(Changed during the build: it does
     not copy the env credentials into the row. The default organization
     falls back to the env for anything unset, so there's nothing to copy,
     and keeping secrets out of the script is simpler. Credentials are
     entered through `/platform`.)*
   - Set `org_id` on every campaign and tenant row.
   - Convert each `campaign_owners` row into an `organizer` membership with
     `phonebank_settings` and `phonebank_launch`.
   - Super admins keep `is_super_admin` and get an `org_admin` membership in
     the default org.
   - Create volunteers from distinct normalized `volunteer_name` values in
     `call_audit`, `contact_interactions` and `contacts.claimed_by`, link
     `volunteer_id` / `claimed_by_volunteer_id` by row id, and add roster
     entries for the campaigns each worked. The display name is the tidiest
     spelling (capitalized, accents kept, not all-caps), then the most used.
   - Run it again after step 3 to pick up rows the previous release wrote in
     between.
3. **Deploy** the new application code (uses only the new functions).
4. **Verify** — every `org_id` is non-null; `volunteer_id` is non-null wherever
   `volunteer_name` is. The backfill script prints these counts and exits
   non-zero if any remain.
5. **Migration B**:
   - Set `org_id` not null everywhere.
   - Drop `campaign_owners`, the old function signatures, and the old
     single-column Qomon unique keys.

New required env var: `ORG_SECRETS_KEY`. The deploy signs everyone out once
because of the cookie format change.

## Testing

- **Name normalization** — trimming, internal whitespace, accents, casing,
  empty input.
- **Secrets** — round-trip, tamper detection, wrong key fails.
- **Guards** — permission matrix: {super admin, org admin, organizer with each
  flag, organizer without, volunteer} × each admin route.
- **Cross-organization isolation** — for every repository and route, a session
  in org A attempting to read or modify org B's campaigns, contacts, calls,
  interactions, volunteers, roster, memberships, and integrations fails. SQL
  functions reject a mismatched `p_org_id`.
- **Sign-in**
  - staff match never falls back to campaign passwords
  - exact volunteer match
  - alias resolution
  - suggestions only after a correct password
  - open vs roster suggestion sources
  - `createNew` refused for roster campaigns
  - `volunteerId` from another org or off-roster refused
  - duplicate campaign passwords rejected at set time
- **Merge** — re-points calls and interactions, flattens alias chains, old
  spelling resolves to the kept volunteer.
- **Twilio per org** — webhook validation uses the org's token and rejects a
  wrong or missing `org`; tokens and recipient legs use the org's credentials;
  default-org env fallback.
- **Migration** — migrate-plan test covers the new files; backfill is
  idempotent and its verification step fails on leftover nulls.
