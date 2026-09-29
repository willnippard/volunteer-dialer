# Campaign Call Desk

A focused browser dialer for a configurable number of approved volunteers (30 by default) across one or more campaigns. Volunteers sign in with their name and their campaign's own volunteer password, click **Next Contact** to get a randomly assigned contact synced in from Qomon, review that contact's name and giving context (never their phone number), then click **Call** to place it. Hanging up or leaving a voicemail always lands on a required feedback form — outcome, notes, support level, and whether the contact asked to be called back — before the volunteer can claim another contact. Feedback is written to our own database immediately and synced to Qomon in the background, without blocking the volunteer. The live conversation is never recorded.

The same deployment also serves an unrelated screen at `/sign-in`: a door check-in list for an in-person event, used by door staff rather than volunteers. It has its own password, its own tables, and no access to the dialer — see "Door check-in" below.

## What is included

- Each campaign has its own volunteer password, changeable by its owners from `/admin`; that password plus a required name gates that campaign's call desk, with no per-volunteer accounts or email delivery.
- **Next Contact** randomly claims one not-yet-contacted contact per click, atomically, with no reclaim path once claimed.
- The contact card shows name, total donations, and member status only — the phone number and Qomon ID never reach the browser.
- The contact's current local time, so nobody dials a 7 a.m. household. It's derived on the server from the contact's city and province (province-wide default, with the cities that genuinely sit in another zone listed as exceptions) and simply isn't shown when the province is missing or unrecognized.
- A collapsible call-script reminder shown from the contact-review step through the end of the call.
- A required feedback form (outcome, notes, support level, and an optional callback request with rough day/time-of-day availability) after every call before the next contact can be claimed.
- Sign out on every signed-in screen, in a global nav alongside the volunteer language toggle and the admin panel link; sign out is disabled for as long as a call is in flight, so nobody strands a claimed contact mid-call.
- Canadian-only server validation for the numbers dialed from stored contacts.
- A browser that can't place calls at all is refused before any call session is reserved, so the volunteer can still hand that contact back with **Skip** instead of losing them to an undialable browser.
- One shared Twilio outbound number with simultaneous calls.
- Separate browser and recipient call legs joined by a private conference.
- Manual **Leave voicemail** handoff that keeps playing after the volunteer disconnects.
- A 90-day audit of volunteer, destination, timing, duration, result, and voicemail state.
- One active call per volunteer and a configurable global concurrency cap (`MAX_CONCURRENT_CALLS`, 30 by default).
- Feedback outcomes, support-level changes, and callback requests sync to Qomon's public API in the background, tagged and logged per attempt, so Qomon stays up to date without the volunteer waiting on it.
- A separate door check-in screen at `/sign-in` for one in-person event: name search over an imported roster, batch check-in, walk-ins typed in at the door, and a background push of each check-in to Qomon.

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

### Set the session secret

There's no more app-wide shared password. Each campaign has its own volunteer password, set when a super-admin creates the campaign and changeable afterward by any of its owners, both through `/admin`. Set this one variable in `.env.local` and in every deployment environment:

```env
AUTH_SESSION_SECRET=run-openssl-rand-hex-32-and-paste-the-output
```

`AUTH_SESSION_SECRET` signs the session cookie; it must be a long random value, not something memorable, and it must never be committed. Rotating it immediately signs every volunteer out, across every campaign; rotating a single campaign's volunteer password from its settings page in `/admin` only blocks new sign-ins to that campaign, since existing sessions stay valid until they expire.

The sign-in form itself also collects the volunteer's name. It is not a credential — it is trimmed and stored in the signed session cookie so calls, feedback, and Qomon interaction comments can be attributed to a volunteer by name.

### Apply the database migrations

```bash
npm run migrate                # .env.local
npm run migrate -- --prod      # .env.production
```

This runs every not-yet-applied file in `supabase/migrations/` in order, over a direct Postgres connection (`SUPABASE_DB_URL` in the target env file — see "Which database the scripts write to" above; the service-role key can't execute arbitrary SQL). It tracks what it's applied in a `schema_migrations` table it creates on first use, and stops immediately if a migration fails rather than continuing past it. Add `--dry-run` to list pending migrations without applying them.

The first time it runs against a database that already has tables from before this script existed (true for every environment as of the campaigns cutover), it records the current files as an already-applied baseline instead of re-running them — it detects this by checking whether `call_audit` already exists. A genuinely empty database instead runs every migration from scratch.

Falling back to the Supabase CLI or pasting SQL into the project's SQL editor still works for a one-off or emergency change; `npm run migrate` just won't know about anything applied that way until its tracking table is created against that database. Together, the migrations create:

- `call_audit`, atomic call reservation and callback-update functions, and a daily 90-day audit cleanup job
- `contacts` and the atomic `claim_next_contact` function backing **Next Contact**
- `contact_interactions`, the required-feedback record for every call outcome (never purged)
- `qomon_support_levels`, `qomon_sync_log`, and `qomon_interaction_tags`, which back the background Qomon sync
- Private `voicemail` storage
- `admins`, one row per admin with their own hashed password, plus `is_super_admin` to mark the admins allowed to create campaigns
- `campaigns`, one row per campaign with its own name, slug, hashed volunteer password, and call script
- `campaign_owners`, the admins who can manage a given campaign's settings
- `campaign_id` on `contacts`, `call_audit`, and `contact_interactions`, scoping every row to exactly one campaign, along with campaign-scoped replacements for `claim_next_contact` and `reserve_call_session`
- `callback_requested`, `callback_days`, and `callback_times` on `contact_interactions`, recording that a contact asked to be called back. A volunteer remembering a phone conversation can't give a reliable timestamp, so this deliberately stores day-of-week and time-of-day preferences instead. Both arrays empty with `callback_requested = true` means "any time works" — there is no separate anytime flag
- `campaign_contact_stats`, the function behind the contact numbers on a campaign's admin page (see "Read a campaign's contact numbers" under Operations)
- `event_contacts` and `event_check_ins` plus the `event_contact_search`, `event_check_in`, `event_pending_qomon_pushes`, and `event_check_in_stats` functions, which back the door check-in screen and are deliberately separate from `contacts` (see "Door check-in")

The volunteer role has no direct access to any of these tables. Application server routes use the service-role key after independently validating the session cookie. Because sign-in no longer identifies individual volunteers by email, `call_audit.volunteer_name` and `contact_interactions.volunteer_name` are populated from the name entered at sign-in rather than an email address.

### Cutover on a deployment that already has data

A fresh install just applies every migration in order and starts at "Campaigns" below. A deployment that already holds real contacts and call history has to run the two campaigns migrations in a specific order, with the backfill in between, because the second one makes `campaign_id` mandatory:

1. Apply `supabase/migrations/20260823000000_add_campaigns.sql`. **This immediately drops the old `claim_next_contact(text)` and `reserve_call_session(uuid, text, uuid, uuid, integer)` signatures and replaces them with campaign-scoped versions.** Until the matching application code is deployed, volunteers on the currently-live app can't take a next contact or place a call. Ship this migration and the new app code in the same maintenance window, or plan for a brief outage.
2. Run the one-time backfill (see "Campaigns" below for what it does and which environment variables it needs):

   ```bash
   npm run backfill-campaign -- "Campaign Name" "Existing Admin Name"
   ```

3. Confirm the backfill left nothing behind. Each of these must return `0`:

   ```sql
   select count(*) from contacts where campaign_id is null;
   select count(*) from call_audit where campaign_id is null;
   select count(*) from contact_interactions where campaign_id is null;
   ```

4. Only once all three return `0`, apply `supabase/migrations/20260823000100_require_campaign_id.sql`. It sets `campaign_id` to `not null` on all three tables and will fail outright if any row is still unassigned.
5. Remove `DIALER_PASSWORD` from the environment once the cutover is verified. The running app no longer reads it — step 2 is the only thing that does, as the seed value for the first campaign's volunteer password.

The session cookie format changed in this release, so the deploy signs everyone out: volunteers and admins all have to sign in again afterward. That's expected, not a fault.

### Campaigns

Every volunteer, contact, and call belongs to a campaign. Campaigns are created from `/admin` by a super-admin, who sets the campaign's name, its initial volunteer password, and its initial owners (admins who can manage that campaign's settings, but not create new campaigns).

Bootstrapping the very first super-admin needs a one-time script, since `/admin` itself requires one to already exist. First create that admin the normal way (`npm run create-admin`, below), then run:

```bash
npm run backfill-campaign -- "Campaign Name" "Existing Admin Name"
```

Reading `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `DIALER_PASSWORD` from the target env file (add `--prod` for production), this promotes the named admin to super-admin and owner, creates the campaign with `DIALER_PASSWORD` as its seed volunteer password, copies whatever voicemail already exists at `SUPABASE_VOICEMAIL_BUCKET`/`SUPABASE_VOICEMAIL_OBJECT` into the new campaign, and reassigns every existing `contacts`, `call_audit`, and `contact_interactions` row to it. Run it once; there's no need for `DIALER_PASSWORD` afterward.

Every campaign after that is created directly from `/admin` — no script involved. Each campaign's voicemail is uploaded from its own settings page at `/admin/campaigns/[id]`, not through Supabase Storage directly (see "Upload the voicemail" below). Each campaign's contact list is imported with its slug:

```bash
npm run import-contacts -- <campaign-slug> path/to/file.csv
```

### Add an admin

Admins are added by hand — there's no self-serve sign-up. An admin still signs in through the normal sign-in form, entering their name and their own password instead of a campaign's; whichever name they type is looked up (case-insensitively) against the `admins` table first. A match is checked only against that admin's own password — it never falls back to a campaign password. Only when no admin has that name is the password checked against every campaign's volunteer password, to sign the volunteer into the matching campaign. An admin session gets an "Admin panel" link in the global nav (`src/components/global-nav.tsx`) on every page, and `/dialer` also redirects any non-volunteer session to `/admin`. That same nav carries **Sign out** for every signed-in role, and the language toggle for volunteers only — the admin console is English, and door staff aren't picking a language at a loud entrance. `/admin` is where they change their own password and reach the campaigns they manage.

To create (or reset) an admin locally, run:

```bash
npm run create-admin -- "Full Name" "their-password"
```

That writes to the `.env.local` database; add `--prod` to create an admin in production instead (see "Which database the scripts write to" above).

Because the volunteer name field doubles as the admin lookup key, once a name is registered as an admin, a volunteer typing that same name (in any casing) is checked against the admin's password rather than any campaign's.

### Seed contacts

Contacts are seeded from a CSV export, not synced live from Qomon (a future spec can add live sync). Run:

```bash
npm run import-contacts -- <campaign-slug> path/to/file.csv
```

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

Rows are upserted by `qomon_id`; phone numbers are validated and normalized the same way call destinations are today. Bad rows (invalid phone, missing required column, a column count that doesn't match the header after parsing) are skipped with a warning and don't block the rest of the import. The script prints a summary of rows added, updated, and skipped.

The door check-in roster is a different table with different rules and its own importer (`npm run import-event-contacts`) — see "Door check-in" below. Nothing about it touches `contacts`.

### Upload the voicemail

Each campaign has its own voicemail recording, uploaded as an MP3 from its settings page at `/admin/campaigns/[id]` (an owner or super-admin can do this — no Supabase Storage access needed). Keep it under 10 MB. Place a staging call to a real mobile voicemail box after every replacement and listen through to the end.

## 3. Twilio setup

The application needs five Twilio values. The Account Auth Token and the API Key Secret are different credentials and are not interchangeable.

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

`MAX_CONCURRENT_CALLS` (optional, defaults to 30) bounds how many calls — browser and recipient legs combined — can be active across all volunteers at once; it's enforced atomically in `reserve_call_session`. Before raising it, confirm with Twilio (Console → Voice → Settings, or a support ticket) that the account's concurrent outbound call limit can absorb roughly double the new value, since each active volunteer call is two simultaneous legs. A single shared caller-ID number placing many concurrent outbound calls can also draw carrier spam-flagging regardless of what Twilio's account limit allows — watch answer rates if you raise this meaningfully.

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

Qomon is no longer a read-only reference — completed calls write outcomes and support-level updates back to it. Set:

```env
QOMON_API_KEY=replace_me
QOMON_API_BASE_URL=https://incoming.qomon.app
CRON_SECRET=replace_me
```

- `QOMON_API_KEY` — a bearer token for Qomon's public API (`Authorization: Bearer <key>`), used server-side only.
- `QOMON_API_BASE_URL` — defaults to `https://incoming.qomon.app`; Qomon also documents a US alternative, `https://incoming-us.qomon.app`.
- `CRON_SECRET` — a shared secret the retry endpoint expects as `Authorization: Bearer <value>`. Generate it the same way as `AUTH_SESSION_SECRET` (`openssl rand -hex 32`).

When a volunteer submits feedback, the outcome is tagged and logged to the contact's Qomon record and, if a support level was chosen, the contact's support-level field is updated — both in the background, after the volunteer's own submission has already succeeded against our database. Every attempt (success or failure) is recorded in `qomon_sync_log`.

A callback request rides along on that same interaction: it adds a `callback requested` tag and a line in the interaction note reading either `Callback requested: any time` or the days and times the contact gave, e.g. `Callback requested: Mon, Wed mornings`. Dialer interactions are filed in Qomon as an outgoing call; the door check-in below is the one caller that files a different interaction type, and it uses the same `QOMON_API_KEY`.

`POST /api/qomon/sync` re-attempts any interaction that doesn't yet have a successful sync log row, and refreshes the cached `qomon_support_levels` list. It's protected by `CRON_SECRET` the same way other cron-triggered routes in this app are. This repo does not currently ship a Vercel Cron schedule wired to it — set one up (or hit the endpoint on your own schedule) before relying on background retries in production.

## 5. Door check-in

`/sign-in` is a door list for a single in-person event, not part of the call desk. It runs dark (a bright white screen held up at a dim entrance is hard to read), it is built for one thumb on a phone, and desktop widens the same rows into a table. Door staff open it once and never navigate away: the password gate and the check-in screen share that one URL.

### Sign in at the door

One password is shared with everyone working the door for the night, and each staffer types their own name alongside it. The name isn't a credential — it's stored in the signed session cookie and recorded against every check-in they make, so the team can ask the right person about a row afterwards. The name always comes from the session, never from the request body.

A door session uses the same cookie as the rest of the app but a separate `event` role that carries no campaign. Every check-in route requires that role specifically, and the role gets nothing else: the dialer needs a volunteer session with a campaign, `/admin` needs an admin, and a token claiming the `event` role while carrying a campaign id is rejected as tampered. Sign out is in the global nav, as everywhere else.

```env
# Required. Shared with door staff for the night; rotate it after the event.
EVENT_CHECK_IN_PASSWORD=
# Optional. Namespaces check-in rows so a later event reuses the same tables
# cleanly. Defaults to mike-party-registration.
EVENT_CHECK_IN_KEY=mike-party-registration
# Optional. All three default to the Maxwell's event links; set only to override.
EVENT_SIGNUP_URL=
EVENT_YOUTH_MEMBERSHIP_URL=
EVENT_ADULT_MEMBERSHIP_URL=
```

Leaving `EVENT_CHECK_IN_PASSWORD` unset does not open the door: the sign-in route refuses everyone with an explicit "not configured yet" error rather than treating a missing password as "no password needed". The three link variables are rendered on the gate before anyone signs in, which is why they can't depend on the password being set.

### Seed the roster

The roster is imported from a Qomon CSV export — the host this app talks to (`incoming.qomon.app`) exposes no contact read endpoint, so there is nothing to poll.

```bash
npm run import-event-contacts -- path/to/export.csv                    # .env.local
npm run import-event-contacts -- --prod --registered path/to/export.csv
```

It reads the same export headers as `npm run import-contacts` (see "Seed contacts" above; `Email`/`mail` is also recognized) and needs `Qomon ID`, `First Name`, and `Last Name` on every row. Unlike `import-contacts`, it deliberately **keeps** rows with no usable phone number, storing the number as null: a phone canvass can't use a contact with no number, but someone with no number on file still walks through a door and still has to be findable by name.

Rows are upserted on `qomon_id`, so re-running with a fresh export on the morning of the event just updates what's already there. Walk-ins added at the door have no `qomon_id` and are never touched by an import.

`--registered` marks every row in that file as on the event's registrant list. No registrant tag existed in Qomon when this shipped, so rows default to not-registered and no-show counts stay at zero rather than inventing absences.

### Working the door

- **Search** needs two characters (two initials count) and runs against a precomputed, accent-folded copy of each name, so an English keyboard finds `Éloïse`, and hyphens and apostrophes split rather than join — `Schuilenburg` finds `Hamelin-Schuilenburg`, `Brien` finds `O'Brien`. Every typed word must prefix-match some word in the name. Up to 50 matches come back, ordered by last name.
- **Check-in is a batch.** Tap each person in a family, confirm the count on the button, and they all go in under the signed-in staffer's name. A row that's already checked in shows who did it and when, and can't be selected again.
- **Repeats are harmless.** One check-in per person per `EVENT_CHECK_IN_KEY` is enforced by a unique constraint, so a device retrying a batch over flaky wifi never duplicates anyone and never sees an error.
- **A dropped network costs a retry, not a person.** A failed batch is held in the browser, shown as "N people waiting to send" with a **Retry now** button, and retried automatically every 15 seconds.
- **Walk-ins** need a first and last name plus either a mobile number or an email — that row has to become a Qomon contact afterwards, and a bare name isn't enough to match or create one.

There's no check-in dashboard yet. For counts during or after the event, call the stats function directly:

```sql
select * from public.event_check_in_stats('mike-party-registration');
```

### What reaches Qomon

After each check-in (and on a retry timer), the door screen asks the server to push pending rows. Each one becomes an interaction on that Qomon contact: type `event` rather than an outgoing call, titled "Checked in at the door", tagged `mike party attendee`, attributed to the staffer's name and stamped with the time they tapped. The attendee tag is the part the campaign actually reads afterwards.

The push never gates the door. A per-person failure is written to `event_check_ins.qomon_error`, the row stays unsynced, and the next push tries again:

```sql
select * from public.event_pending_qomon_pushes('mike-party-registration');
```

Walk-ins are the one case that can't self-resolve: there is no Qomon contact to attach an interaction to, so they stay pending with that reason recorded until someone creates them in Qomon (the door screen's "Add someone to Qomon" link is the intended path). Nothing creates Qomon contacts automatically.

### Reusing the tables for another event

Change `EVENT_CHECK_IN_KEY`. Check-in rows are namespaced by it, so the next event starts with an empty attendance list while the imported roster stays where it is. `registered` is not namespaced — it lives on the roster row — so clear or re-import it before trusting a second event's registrant and no-show numbers. The attendee tag pushed to Qomon is also fixed to this event's wording (`mike party attendee`) and would need changing in `src/lib/check-in/domain.ts`.

## 6. Vercel deployment

Create a Vercel project rooted at this `volunteer-dialer` directory. Copy every value from `.env.example` into the Production and Preview environment settings, using separate Supabase/Twilio projects or numbers for staging where practical. The door check-in variables are intentionally blank in `.env.example`: `/sign-in` stays unusable until `EVENT_CHECK_IN_PASSWORD` is set in the environment, and the rest have working defaults.

`APP_BASE_URL` must exactly match the public origin Twilio calls, including `https` and without a trailing slash. Twilio signature verification intentionally fails if the origin differs.

Deploy, then confirm this public endpoint is configured in the TwiML App:

- `/api/twilio/browser` — TwiML App browser calls

Recipient status and voicemail completion callback URLs are attached automatically when a call begins.

## 7. Pilot checklist

Before inviting all volunteers:

1. Sign in with a name and the campaign's volunteer password and confirm a missing name or a wrong password is rejected.
2. Confirm the session survives a page reload and clears after **Sign out**.
3. Click **Next Contact**, confirm the contact card shows name, donations, member status, and the contact's current local time, and confirm the phone number never appears anywhere in the page.
4. Allow microphone access and complete a live call in Chrome, Edge, Firefox, and Safari. On iOS Safari especially, confirm the first call produces audio in both directions — the Twilio device is built on the tap itself, and losing that gesture is what silences a call.
5. Test busy, rejected, unanswered, and normal hang-up outcomes, and confirm each lands on the required feedback form before **Next Contact** is available again.
6. Reach real voicemail, wait for the beep, click **Leave voicemail**, close the tab, and confirm the full MP3 arrives.
7. Reload or close the tab while reviewing a contact, on a call, or awaiting feedback, and confirm the browser warning appears (the contact is already permanently claimed at that point, with no reclaim path).
8. Run a controlled 30-session test and confirm a thirty-first request receives the capacity message.
9. Submit one call with **Callback requested** left on "Any time works" and another with specific days and times, and confirm the form refuses to submit when "Any time works" is unchecked with nothing picked.
10. Confirm `call_audit` has the correct E.164 destination, final status, duration, and voicemail state, and that `contact_interactions` recorded the submitted outcome, notes, support level, and callback fields.
11. Confirm no Twilio recording was created.
12. Confirm a submitted outcome, support-level change, and callback request all appear on the contact in Qomon (check `qomon_sync_log` for the attempt if not).
13. Confirm **Sign out** is disabled while a call is in flight and works again once it ends.

Before the event, walk the door screen too: sign in at `/sign-in` with the event password, find someone by last name, check in two people at once, re-tap one and confirm they show as already checked in rather than erroring, add a walk-in, and confirm the check-ins appear on those contacts in Qomon with the `mike party attendee` tag (`event_pending_qomon_pushes` shows anything still waiting).

Real carrier calls and 30-call concurrency cannot be proven by the local automated suite; they require the configured staging services.

## 8. Operations

### Replace the voicemail

Upload a new MP3 from that campaign's settings page at `/admin/campaigns/[id]` (an owner or super-admin can do this — no Supabase Storage access needed), then make a staging voicemail call. The application creates a fresh short-lived signed URL for every handoff, so the new recording is used immediately.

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

### Read a campaign's contact numbers

A campaign's settings page at `/admin/campaigns/[id]` shows three numbers, all from `campaign_contact_stats`:

| Number | Means |
| --- | --- |
| Total contacts | Every contact assigned to the campaign. |
| Called | Distinct contacts with at least one logged outcome, **including** no answer and voicemail — the call was still placed. |
| Remaining in pool | Contacts **Next Contact** can still hand out. |

"Called" deliberately counts `contact_interactions` rows rather than `contacts.contacted`. That column is set the moment a contact is handed to a volunteer and cleared again on skip, so it counts check-outs — including the ones where the volunteer closed the tab without ever dialling. It's what "Remaining in pool" is derived from, which is why the two don't add up to the total.

### Review recent feedback and Qomon sync failures

```sql
select ci.volunteer_name, ci.outcome, ci.support_level,
       ci.callback_requested, ci.callback_days, ci.callback_times, ci.created_at
from public.contact_interactions ci
order by ci.created_at desc
limit 100;

select * from public.qomon_sync_log where success = false order by attempted_at desc limit 50;
```

A row with `callback_requested = true` and both arrays empty means the contact was happy to be called back any time — that's the recorded answer, not a missing one.

### Audit the contact list

`scripts/audit-contacts.ts` is read-only — it writes nothing, ever — and answers the two questions that matter before a calling shift: could a volunteer reach the same person twice, and has the dialer's copy drifted from Qomon?

```bash
npx tsx scripts/audit-contacts.ts                                    # .env.local
npx tsx scripts/audit-contacts.ts path/to/cleaned_export.csv --prod
```

Without a CSV it reports per-campaign totals, phone numbers appearing on more than one contact row (`qomon_id` is unique, so the same person imported under two Qomon records slips straight through), and same-name/different-phone pairs that are probably duplicates. Given a cleaned Qomon export it also reports rows that exist here but not there (deleted or filtered out in Qomon), rows missing from here, and how many contacts have drifted on phone, city, membership status, language, or name. Phone numbers are masked in its output.

### Emergency shutdown

Rotate `AUTH_SESSION_SECRET` (and redeploy), revoke the Twilio API key, or disable outbound Voice geographic permissions. Rotating the session secret invalidates every existing session immediately — volunteers, admins, and any door staff signed in at `/sign-in`; also rotate the affected campaign's volunteer password from its settings page in `/admin` (and `EVENT_CHECK_IN_PASSWORD`, if a door shift is live) at the same time so no one can simply sign back in. Revoking the API key stops the server from creating or modifying Twilio calls.

## 9. Verification commands

```bash
npm test
npm run lint
npm run typecheck
npm run build
```

The unit/component suite covers Canadian validation, call-state monotonicity, ownership, idempotency, stored-destination dialing, voicemail handoff/failure, TwiML content, webhook signatures, sign-in interaction (including the required name field), contact claiming, the contact-privacy boundary (only name/donations/member status ever reach the browser), required-feedback submission including callback windows, timezone resolution for every province and city exception, the Qomon client, leave-page protection, the browser call controls (gesture-time device setup, unsupported browsers, and output-device selection), and the door check-in domain rules, service, routes, repository, and screen.
