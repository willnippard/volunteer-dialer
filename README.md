# Phone Bank

A focused browser phone bank for volunteers across one or more organizations, each with its own campaigns, staff, volunteers, and Qomon and Twilio accounts. Volunteers sign in with their name and their campaign's own volunteer password, click **Next Contact** to get a randomly assigned contact synced in from Qomon, review that contact's name and giving context (never their phone number), then click **Call** to place it. Hanging up or leaving a voicemail always lands on a required feedback form — outcome, notes, and support level — before the volunteer can claim another contact. Feedback is written to our own database immediately and synced to Qomon in the background, without blocking the volunteer. The live conversation is never recorded.

## What is included

- Organizations, each with its own campaigns, staff, volunteers, and Qomon and Twilio credentials, kept apart in every query and SQL function.
- Staff sign in with their own name and password as an org admin or organizer; organizers get four org-wide permissions (texting access, texting send, phone bank settings, phone bank launch) from their org admins. A super admin works across every organization.
- Each campaign has its own volunteer password; that password plus a name gates its phone bank. Every volunteer name becomes a volunteer record in the organization, and sign-in steers people back to the name they used before (remembered in the browser, with suggestions for near misses), so one person's calls stay together. A campaign can also require a roster, so only volunteers an organizer added can sign in.
- **Next Contact** randomly claims one not-yet-contacted contact per click, atomically, with no reclaim path once claimed.
- The phone bank shows how many people are left to call in the campaign, and once nobody is left it shows a "Campaign complete" message instead of the **Next Contact** button. Campaigns that repeat contacts, and campaigns with no contacts yet, show no count.
- The contact card shows name, total donations, and member status only — the phone number and Qomon ID never reach the browser.
- A collapsible call-script reminder shown from the contact-review step through the end of the call.
- A required feedback form (outcome, notes, support level) after every call before the next contact can be claimed.
- Canadian-only server validation for the numbers dialed from stored contacts.
- Each organization calls through its own Twilio subaccount and number (billed to the parent account, reported per subaccount).
- Separate browser and recipient call legs joined by a private conference.
- Manual **Leave voicemail** handoff that keeps playing after the volunteer disconnects. A campaign can have several recordings and play a different one by membership status, language, or tag.
- A 90-day audit of volunteer, destination, timing, duration, result, and voicemail state.
- One active call per volunteer and a configurable global concurrency cap (`MAX_CONCURRENT_CALLS`, 30 by default).
- Feedback outcomes and support-level changes sync to Qomon's public API in the background, tagged and logged per attempt, so Qomon stays up to date without the volunteer waiting on it.

## 1. Local requirements

- Node.js 22 or later.
- A Supabase project (used for contacts, call audit, feedback, and voicemail storage, not for authentication).
- A Twilio project with Programmable Voice, a Canadian voice number, and a Standard API key.
- A Qomon account with API access, used to sync call outcomes and support-level updates.

Install and run:

```bash
npm ci
cp .env.example .env.local
npm run dev
```

Microphone access requires `localhost` or HTTPS. Fill in `.env.local` before testing authentication or calls.

### Which database the scripts write to

Every script in `scripts/` connects with the service-role key, so the target is chosen by a flag rather than by whatever is exported in your shell:

```bash
npm run create-admin -- "Full Name" "their-password"           # .env.local
npm run create-admin -- --prod "Full Name" "their-password"    # .env.production
```

No flag means `.env.local`. `--prod` is the only way to reach production, and it can sit anywhere in the argument list. Each script prints its target before touching anything:

```
-> dev — .env.local, Supabase project abcdefgh
!! PRODUCTION — .env.production, Supabase project ijklmnop
```

The values in the chosen file **override** anything already in the environment. That is deliberate: `node --env-file` leaves an inherited variable alone, so a `NEXT_PUBLIC_SUPABASE_URL` exported by your shell profile silently wins and the script writes to a database you never named. Exported credentials are ignored entirely — the file is the only source.

## 2. Auth and Supabase setup

### Set the session secrets

Set these in `.env.local` and in every deployment environment:

```env
AUTH_SESSION_SECRET=run-openssl-rand-hex-32-and-paste-the-output
ORG_SECRETS_KEY=run-openssl-rand-hex-32-and-paste-the-output
```

`AUTH_SESSION_SECRET` signs the session cookie; it must be a long random value, not something memorable, and it must never be committed. Rotating it immediately signs everyone out; rotating a single campaign's volunteer password from its settings page in `/campaigns` only blocks new sign-ins to that campaign, since existing sessions stay valid until they expire. Closing the campaign from the same page stops its volunteers on their next click.

`ORG_SECRETS_KEY` encrypts each organization's stored Qomon and Twilio secrets (AES-256-GCM). Losing it makes those stored credentials unreadable, so keep it with the other secrets; the default organization's env-var fallbacks keep working without it.

The name typed at sign-in resolves to a volunteer record in the campaign's organization (see "Volunteers" below), and is written alongside every call, interaction, and Qomon comment.

### Apply the database migrations

```bash
npm run migrate                # .env.local
npm run migrate -- --prod      # .env.production
```

This runs every not-yet-applied file in `supabase/migrations/` in order, over a direct Postgres connection (`SUPABASE_DB_URL` in the target env file — see "Which database the scripts write to" above; the service-role key can't execute arbitrary SQL). It tracks what it's applied in a `schema_migrations` table it creates on first use, and stops immediately if a migration fails rather than continuing past it. Add `--dry-run` to list pending migrations without applying them.

The first time it runs against a database that already has tables from before this script existed (true for every environment as of the campaigns cutover), it records the current files as an already-applied baseline instead of re-running them — it detects this by checking whether `call_audit` already exists. A genuinely empty database instead runs every migration from scratch.

Falling back to the Supabase CLI or pasting SQL into the project's SQL editor still works for a one-off or emergency change; `npm run migrate` just won't know about anything applied that way until its tracking table is created against that database. Together, the migrations create:

- `call_audit`, atomic call reservation and callback-update functions, and a daily 90-day audit cleanup job
- `contacts`, one per Qomon ID per organization and shared by its campaigns; `campaign_contacts`, who is on each campaign's list and whether they've been called; and the atomic `claim_next_campaign_contact` function backing **Next Contact**
- `contact_interactions`, the required-feedback record for every call outcome (never purged)
- `qomon_support_levels`, `qomon_sync_log`, and `qomon_interaction_tags`, which back the background Qomon sync, plus the `qomon_unsynced_interactions` function the scheduled retry uses to find interactions that still need syncing
- Private `voicemail` storage, and `campaign_voicemails`, each campaign's recordings and the rule for who hears each one
- `organizations`, each with its own (encrypted) Qomon and Twilio credentials
- `admins`, one row per staff member with their own hashed password, plus `is_super_admin` for the platform owner; `org_memberships` gives each staff member a role and permissions in an organization
- `campaigns`, one row per campaign in an organization, with its own name, slug, hashed volunteer password, call script, and whether it requires a roster
- `volunteers`, one per normalized name per organization (merged names stay behind as aliases), and `campaign_volunteers`, each campaign's roster
- `org_id` on campaigns, calls, interactions, and the Qomon and event tables, and organization-checked functions for claiming contacts and reserving calls

The volunteer role has no direct access to any of these tables. Application server routes use the service-role key after independently validating the session cookie and the caller's organization; the SQL functions that touch tenant data check the organization again themselves. `call_audit` and `contact_interactions` record both the volunteer's id and the name they had at the time.

### Organizations rollout on a deployment that already has data

A fresh install applies every migration and starts at "Organizations and staff" below. A deployment from before organizations moves its data into a default organization. Every step leaves the running app working:

1. Apply migration `20261203000000_add_organizations.sql` (`npm run migrate -- --prod`). It only adds tables, nullable columns, and new SQL functions alongside the old ones.
2. Backfill: `npm run backfill-organizations -- --prod "Organization Name"`. It creates the default organization, moves campaigns, calls, interactions, and the Qomon and event rows into it, makes super admins org admins and campaign owners organizers (with phone bank settings and launch), and turns every volunteer name already typed into a volunteer record linked to their calls, interactions, and claims. It ends with a table of anything still unfilled, which must all be 0.
3. Apply `20261203000100_scope_contact_qomon_id_to_campaign.sql` and deploy the release that uses organizations. Use that release's `import-contacts` from then on: the old one stops working once the contact constraint changes.
4. Run the backfill once more, to pick up anything the previous release wrote between steps 2 and 3.

The session cookie format changes with step 3, so everyone signs in again once. That's expected, not a fault.

### Shared contacts rollout on a deployment that already has data

`20261211000000_share_contacts_across_campaigns.sql` combines each organization's copies of the same Qomon contact. Apply it (`npm run migrate -- --prod`) just before deploying the release that uses it, while nobody is calling: calls made in between are missing from the new campaign lists. It keeps the old columns and functions, so the previous release still runs.

### Organizations and staff

Everything belongs to an organization: campaigns, volunteers, contacts, calls, and each organization's own Qomon and Twilio credentials. The **default organization** is the one existing data was moved into; it falls back to the `QOMON_*` and `TWILIO_*` env vars for any credential it doesn't have stored. Every other organization needs its own.

Staff sign in through the normal sign-in form with their own name and password; whatever name is typed is looked up (case-insensitively) against staff first, and a match is checked only against that person's own password — never a campaign's. Staff names are unique across the platform for that reason.

- A **super admin** (`is_super_admin`) can work in any organization and switch between them from `/admin` or `/campaigns`.
- An **org admin** does everything inside their organization: creates campaigns, and manages staff and permissions.
- An **organizer** runs campaigns. They see every campaign in the organization; changing a phone bank's settings needs the *phone bank settings* permission, and opening or closing it needs *phone bank launch*. *Texting access* and *texting send* are stored for the texting features to come.

To create a staff account, or reset its password, run:

```bash
npm run create-admin -- "Full Name" "their-password" [--super] [--org <org-slug> --role org_admin|organizer]
```

That writes to the `.env.local` database; add `--prod` for production (see "Which database the scripts write to" above). Someone signed in with a temporary password set this way is shown the password form first.

**Managing it all from the app:**

- `/platform` (super admins only) lists every organization, creates new ones, and holds each one's Qomon and Twilio credentials. Secrets are write-only: the page shows whether each is set and how it ends, never the value. "Work in this organization" switches into it.
- **People** in `/admin` (org admins) adds staff — someone new with a temporary password they change on first sign-in, or someone who already signs in elsewhere — and sets each person's role and permissions. An organization always keeps at least one org admin.
- **Volunteers** in `/admin` (all staff) lists everyone who has signed in, with their calls, campaigns and last sign-in. When one person shows up under two names, merge the stray spelling into the right one: their calls and roster places move over, and the old spelling keeps signing in as them.
- Each campaign's **Volunteers** card adds and removes volunteers, and sets whether anyone with the password can sign in or only the people on its list.

Campaigns are created from `/campaigns` by an org admin, in the organization they're working in. From the command line, `npm run new-campaign -- --org <org-slug> ...` sets one up with its contacts and voicemail in one step.

### A demo organization

To show the app off, or train volunteers, without any risk:

```bash
npm run seed-demo-organization -- [--prod] --password <phone bank password> --roster-password <roster password> [--organizer-password <password>] [--reset]
```

This builds "Riverbend Community Action (Demo)": an open phone bank that never runs out, a roster-only campaign that counts down, 44 fictional contacts, 12 volunteers (a few deliberately spelled two ways, for showing merges) with three weeks of call history, and optionally a "Demo Organizer" with only the phone bank settings permission. It's safe by construction: its campaigns **simulate calls** (the dialer rings, connects and ends on screen and nothing reaches Twilio), it has no Qomon key (nothing syncs), and every phone number is in the 555-01xx range reserved for fiction. It only ever writes to the organization with slug `demo`; `--reset` wipes that organization's content and builds it again. Campaign passwords must be unique across every active campaign.

Simulated calls are a campaign setting (`simulate_calls`) with no switch in the app, so a real campaign can't be flipped to calls that go nowhere.

### Volunteers

A volunteer is a name in an organization, matched ignoring case, spacing, and accents ("Zoé  Tremblay" and "zoe tremblay" are one person). When a typed name doesn't match exactly, sign-in offers up to five close names to pick from — "Sam" offers "Sam Lee" — and, in an open campaign, "I'm new". The browser also remembers the last name used and pre-fills it. Campaigns are open by default: anyone with the password can sign in, and doing so adds them to the campaign's roster. A campaign can instead require its roster, so volunteers pick their name from the list organizers keep and can't add themselves.

### Seed contacts

Contacts are seeded from a CSV export, not synced live from Qomon (a future spec can add live sync). Run:

```bash
npm run import-contacts -- <org-slug> <campaign-slug> path/to/file.csv
```

The same person can be in several campaigns. An organization has one contact per Qomon ID, so importing adds people to the named campaign and updates their details in every campaign they're on. Import full Qomon exports: a column missing from the file is cleared. Organizations never share contacts.

The CSV needs a header row (column order doesn't matter). Either Qomon's own export headers or the equivalent snake_case names work:

| Qomon export header | snake_case equivalent |
|---|---|
| `Qomon ID` | `qomon_id` |
| `First Name` | `first_name` |
| `Last Name` | `last_name` |
| `Mobile Phone` | `phone` |
| `Donation Total` | `total_donations` |
| `Membership status` | `member_status` |
| `Preferred Language` | `preferred_language` |
| `City` | `city` |
| `Riding` | `riding` |
| `state` | `province` |
| `tags` | `tags` |

`tags` is a comma-separated list in a single (usually quoted) cell, e.g. `"green party member, youth"` — confirmed against a real export. The importer's CSV parser is quote-aware (handles commas and `""`-escaped quotes inside quoted fields per RFC 4180), so a quoted comma in any column is parsed correctly rather than shifting later columns.

Rows are upserted by organization and `qomon_id`; phone numbers are validated and normalized the same way call destinations are today. Bad rows (invalid phone, missing required column, a column count that doesn't match the header after parsing) are skipped with a warning and don't block the rest of the import. The script prints a summary of rows added, updated, and skipped.

### Upload the voicemail

Each campaign has one or more voicemail recordings, managed from its settings page at `/campaigns/[id]` (anyone with the phone bank settings permission can do this — no Supabase Storage access needed). Each has a name and an MP3 up to 4 MB. Place a staging call to a real mobile voicemail box after adding or replacing one, and listen through to the end.

Add the **default** first: it's what everyone hears unless a rule says otherwise. Every other recording has a rule on membership status, preferred language, or tags, with values picked from that campaign's own contacts. Rules are checked top to bottom and the first match plays. Contacts with nothing recorded for a rule's field don't match it. For language, variants count as the same: `en_US` and `en_CA` are both English.

The default can't be deleted while other recordings remain.

## 3. Twilio setup

Each organization calls through its own Twilio **subaccount**, so its numbers and costs stay separate while billing rolls up to the parent account. The steps below set up the default organization through env vars; another organization gets the same six values from its own subaccount, stored encrypted on its organization row. The Account Auth Token and the API Key Secret are different credentials and are not interchangeable.

| Environment variable | Format | Where to obtain it | Purpose |
| --- | --- | --- | --- |
| `TWILIO_ACCOUNT_SID` | `AC...` | Console home, under **Account Info** | Identifies the Twilio account. |
| `TWILIO_AUTH_TOKEN` | Secret text | Console home, under **Account Info**; click **Show** | Verifies that webhook requests really came from Twilio. |
| `TWILIO_API_KEY_SID` | `SK...` | **Admin → Account management → API keys & tokens** | Authenticates server API calls and signs browser Voice tokens. |
| `TWILIO_API_KEY_SECRET` | Secret text | Displayed once when the API key is created | Secret paired with the `SK...` API Key SID. |
| `TWILIO_TWIML_APP_SID` | `AP...` | The TwiML App created below | Tells browser calls which Voice webhook to request. |

Keep both secrets only in `.env.local` and the deployment environment. Never commit them or expose them with a `NEXT_PUBLIC_` name.

### 1. Upgrade the Twilio account for real calls

A trial account can call only destination numbers verified in that Twilio account. It is useful for a single controlled test, but it cannot call the volunteer list. Upgrade the Twilio account before the pilot.

### 2. Record the Account SID and Auth Token

Open the Twilio Console home page and find **Account Info**:

1. Copy **Account SID** into `TWILIO_ACCOUNT_SID`.
2. Click **Show** beside **Auth Token**, then copy it into `TWILIO_AUTH_TOKEN`.

The application does not use the Auth Token to place calls. It uses it only to validate Twilio's `X-Twilio-Signature` on every webhook. If the Auth Token is rotated, update the deployment environment immediately or all Twilio webhooks will be rejected.

### 3. Create a Standard API key

In Twilio Console:

1. Open **Admin → Account management → API keys & tokens**.
2. Select the **US1** region, which is the region used by this application.
3. Click **Create API key**.
4. Name it `Campaign Call Desk`.
5. Choose **Standard**, then create it.
6. Copy the `SK...` SID into `TWILIO_API_KEY_SID`.
7. Copy the secret into `TWILIO_API_KEY_SECRET` before leaving the page. Twilio shows it only once.

Do not choose a Restricted key. Twilio currently supports browser Voice Access Tokens only with Main or Standard keys; Standard is the narrower appropriate choice here. The application uses this key to create, end, and redirect outbound calls and to issue short-lived browser Voice tokens.

### 4. Buy or select the shared Canadian number

In **Phone Numbers → Manage → Buy a number**, choose a Canadian number with the **Voice** capability. Complete any identity or address requirements Twilio presents. Then open **Phone Numbers → Manage → Active numbers**, select the number, and copy it in E.164 format:

```env
TWILIO_PHONE_NUMBER=+14165550198
```

This one number is the caller ID for every volunteer. It can support simultaneous calls; it is not assigned to one volunteer.

The application does not accept or route incoming calls. Do not configure the number's **A call comes in** setting to point at this application.

### 4a. Set the global concurrency cap

`MAX_CONCURRENT_CALLS` (optional, defaults to 30) bounds how many calls — browser and recipient legs combined — can be active across all volunteers at once; it's enforced atomically in `reserve_campaign_call`. Before raising it, confirm with Twilio (Console → Voice → Settings, or a support ticket) that the account's concurrent outbound call limit can absorb roughly double the new value, since each active volunteer call is two simultaneous legs. A single shared caller-ID number placing many concurrent outbound calls can also draw carrier spam-flagging regardless of what Twilio's account limit allows — watch answer rates if you raise this meaningfully.

### 5. Create the browser TwiML App

The application must already have a stable public HTTPS address. In **Voice → Manage → TwiML Apps**:

1. Click **Create new TwiML App**.
2. Set the friendly name to `Campaign Call Desk Browser`.
3. Under **Voice Configuration**, set **Request URL** to:

   ```text
   https://dial.example.ca/api/twilio/browser
   ```

4. Set the HTTP method to **POST** and save.
5. Copy the resulting `AP...` SID into `TWILIO_TWIML_APP_SID`.

For any organization other than the default, create the TwiML App inside that organization's subaccount and add its id to the URL — `https://dial.example.ca/api/twilio/browser?org=<organization-id>` — because Twilio signs each subaccount's webhooks with that subaccount's own auth token, and the app checks the signature against the organization the URL names. Every other webhook URL the app hands Twilio already carries it.

Leave the TwiML App's fallback and status callback fields blank. Recipient status callback URLs are attached automatically by the application when each call begins.

### 6. Lock outbound calling to Canada

Open **Voice → Settings → Geo permissions**, enable Canada, and disable countries the campaign does not call. The application separately rejects non-Canadian numbers, so this provides an account-level backstop.

### 7. Match the public URL exactly

Set `APP_BASE_URL` to the same public origin used in every Twilio URL, with HTTPS and no trailing slash:

```env
APP_BASE_URL=https://dial.example.ca
```

Twilio signs the exact webhook URL. A mismatch in the scheme, hostname, port, path, or query string will make signature verification fail. `localhost` is not sufficient for Twilio webhooks; use the deployed application or a temporary public HTTPS tunnel for local testing.

Before the pilot, configure Twilio usage triggers or spending alerts. The application caps active sessions, but Twilio alerts protect against account-level misuse outside the application.

## 4. Qomon setup

Qomon is no longer a read-only reference — completed calls write outcomes and support-level updates back to it. Each organization syncs to its own Qomon account (two organizations may share a key and are still kept apart); the env vars below are the default organization's. An organization with no key keeps its interactions and syncs them once one is set. Set:

```env
QOMON_API_KEY=replace_me
QOMON_API_BASE_URL=https://incoming.qomon.app
CRON_SECRET=replace_me
```

- `QOMON_API_KEY` — a bearer token for Qomon's public API (`Authorization: Bearer <key>`), used server-side only.
- `QOMON_API_BASE_URL` — defaults to `https://incoming.qomon.app`; Qomon also documents a US alternative, `https://incoming-us.qomon.app`.
- `CRON_SECRET` — a shared secret the retry endpoint expects as `Authorization: Bearer <value>`. Generate it the same way as `AUTH_SESSION_SECRET` (`openssl rand -hex 32`).

When a volunteer submits feedback, the outcome is tagged and logged to the contact's Qomon record and, if a support level was chosen, the contact's level of support is set through Qomon's `POST /contacts/upsert` (which changes only that field) — both in the background, after the volunteer's own submission has already succeeded against our database. Every attempt (success or failure) is recorded in `qomon_sync_log`.

`/api/qomon/sync` goes through each organization that has a Qomon key. For each one it first refreshes the cached `qomon_support_levels` list (including each level's Qomon form id and value, which the support-level update needs), then re-attempts every interaction target that has no successful sync log row and fewer than 5 failed ones, oldest first, up to 500 interactions per organization per run. One organization failing doesn't stop the others. Interactions from campaigns with Qomon sync turned off are skipped. It's protected by `CRON_SECRET` (sent as the bearer token).

`vercel.ts` runs it as a Vercel Schedule named `qomon-sync`, daily at 05:00 America/Toronto, so a target that keeps failing is retried daily until it has 5 failed attempts (counting the first one, made right after the call), then left in `qomon_sync_log` for someone to look at. To run it on demand, use the project's Schedules page or `vercel schedules invoke qomon-sync`. The schedule calls the route with `POST`; `GET` also works if you trigger it by hand.

After applying the migration that adds the form id and value columns, support-level syncs fail (and are logged) until the support-level list has been refreshed once, so run the schedule on demand after deploying.

## 5. Vercel deployment

Create a Vercel project rooted at this `volunteer-dialer` directory. Copy every value from `.env.example` into the Production and Preview environment settings, using separate Supabase/Twilio projects or numbers for staging where practical.

`APP_BASE_URL` must exactly match the public origin Twilio calls, including `https` and without a trailing slash. Twilio signature verification intentionally fails if the origin differs.

Deploy, then confirm this public endpoint is configured in the TwiML App:

- `/api/twilio/browser` — TwiML App browser calls

Recipient status and voicemail completion callback URLs are attached automatically when a call begins.

### Separate addresses (optional)

By default every page is served from one address. To put Phone Bank on its own, attach both addresses to the Vercel project, set these in **Production only**, and redeploy:

```env
SUITE_ORIGIN=https://www.example.ca
PHONEBANK_ORIGIN=https://phonebank.example.ca
COOKIE_DOMAIN=example.ca
```

- `SUITE_ORIGIN` — sign-in, admin, platform and event check-in.
- `PHONEBANK_ORIGIN` — volunteer pages and campaigns.
- `COOKIE_DOMAIN` — the domain both share, so one sign-in covers both. Every site under it receives the sign-in cookie, so only host trusted projects there.

Set all three together. Everyone signs in again after the switch. To undo it, remove all three and redeploy. `/api/*` never redirects, so `APP_BASE_URL` and the Twilio URLs stay as they are.

## 6. Pilot checklist

Before inviting all volunteers:

1. Sign in with a name and the campaign's volunteer password and confirm a missing name or a wrong password is rejected.
2. Confirm the session survives a page reload and clears after **Sign out**.
3. Click **Next Contact**, confirm the contact card shows name, donations, and member status, and confirm the phone number never appears anywhere in the page.
4. Allow microphone access and complete a live call in Chrome, Edge, Firefox, and Safari.
5. Test busy, rejected, unanswered, and normal hang-up outcomes, and confirm each lands on the required feedback form before **Next Contact** is available again.
6. Reach real voicemail, wait for the beep, click **Leave voicemail**, close the tab, and confirm the full MP3 arrives.
7. Reload or close the tab while reviewing a contact, on a call, or awaiting feedback, and confirm the browser warning appears (the contact is already permanently claimed at that point, with no reclaim path).
8. Run a controlled 30-session test and confirm a thirty-first request receives the capacity message.
9. Confirm `call_audit` has the correct E.164 destination, final status, duration, and voicemail state, and that `contact_interactions` recorded the submitted outcome, notes, and support level.
10. Confirm no Twilio recording was created.
11. Confirm a submitted outcome and support-level change both appear on the contact in Qomon (check `qomon_sync_log` for the attempt if not).

Real carrier calls and 30-call concurrency cannot be proven by the local automated suite; they require the configured staging services.

## 7. Operations

### Replace the voicemail

Use **Replace MP3** on the recording in that campaign's settings page at `/campaigns/[id]` (anyone with the phone bank settings permission can do this — no Supabase Storage access needed), then make a staging voicemail call. The application creates a fresh short-lived signed URL for every handoff, so the new recording is used immediately.

### Review recent calls

Use the Supabase Table Editor or:

```sql
select volunteer_name,
       destination_e164,
       created_at,
       connected_duration_seconds,
       status,
       voicemail_state
from public.call_audit
order by created_at desc
limit 100;
```

### Review recent feedback and Qomon sync failures

```sql
select ci.volunteer_name, ci.outcome, ci.support_level, ci.created_at
from public.contact_interactions ci
order by ci.created_at desc
limit 100;

select * from public.qomon_sync_log where success = false order by attempted_at desc limit 50;
```

### Emergency shutdown

Rotate `AUTH_SESSION_SECRET` (and redeploy), revoke the Twilio API key, or disable outbound Voice geographic permissions. Rotating the session secret invalidates every existing session immediately; also rotate the affected campaign's volunteer password from its settings page in `/campaigns` at the same time so no one can simply sign back in. Revoking the API key stops the server from creating or modifying Twilio calls.

## 8. Verification commands

```bash
npm test
npm run lint
npm run typecheck
npm run build
```

The unit/component suite covers Canadian validation, call-state monotonicity, ownership, idempotency, stored-destination dialing, voicemail handoff/failure, TwiML content, webhook signatures, sign-in interaction (including the required name field), contact claiming, the contact-privacy boundary (only name/donations/member status ever reach the browser), required-feedback submission, the Qomon client, leave-page protection, and the browser call controls.

GitHub Actions CI (`.github/workflows/ci.yml`) runs lint, typecheck, tests, and `npm audit --omit=dev --audit-level=high` on every pull request and push to `main`, and scans the full git history for secrets with gitleaks. Dependabot opens weekly npm and GitHub Actions update PRs. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## License

Copyright (C) 2026 Will Nippard

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the [GNU Affero General Public License](LICENSE) for more details.

If you run a modified version of this app for others to use over a network, the AGPL requires you to offer those users the corresponding source code. Every page has a "Source code" link in its footer for this; if you run a modified copy, change `SOURCE_CODE_URL` in `src/components/source-footer.tsx` to point at your own fork.
