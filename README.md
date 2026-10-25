# Campaign Call Desk

A focused browser dialer for a configurable number of approved volunteers (30 by default) across one or more campaigns. Volunteers sign in with their name and their campaign's own volunteer password, click **Next Contact** to get a randomly assigned contact synced in from Qomon, review that contact's name and giving context (never their phone number), then click **Call** to place it. Hanging up or leaving a voicemail always lands on a required feedback form — outcome, notes, and support level — before the volunteer can claim another contact. Feedback is written to our own database immediately and synced to Qomon in the background, without blocking the volunteer. The live conversation is never recorded.

## What is included

- Each campaign has its own volunteer password, changeable by its owners from `/admin`; that password plus a required name gates that campaign's call desk, with no per-volunteer accounts or email delivery.
- **Next Contact** randomly claims one not-yet-contacted contact per click, atomically, with no reclaim path once claimed.
- The contact card shows name, total donations, and member status only — the phone number and Qomon ID never reach the browser.
- A collapsible call-script reminder shown from the contact-review step through the end of the call.
- A required feedback form (outcome, notes, support level) after every call before the next contact can be claimed.
- Canadian-only server validation for the numbers dialed from stored contacts.
- One shared Twilio outbound number with simultaneous calls.
- Separate browser and recipient call legs joined by a private conference.
- Manual **Leave voicemail** handoff that keeps playing after the volunteer disconnects.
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

### Set up a campaign from the inbox folder

`npm run new-campaign` does the whole setup in one command, so a campaign can be handed over as a folder of files rather than a sequence of steps. Drop the contact list, the voicemail, and (optionally) the call script into a folder under `campaign-inbox/`, then:

```bash
npm run new-campaign -- [--prod] \
  --name "Campaign Name" \
  --password <volunteer-password> \
  --csv campaign-inbox/<folder>/contacts.csv \
  --voicemail campaign-inbox/<folder>/voicemail.mp3 \
  [--script campaign-inbox/<folder>/call-script.md]
```

It validates every input before it writes anything — files readable, voicemail a non-empty MP3, at least one usable contact, password long enough and not already used by another active campaign, slug not taken — so a failure leaves no half-built campaign behind. Then it creates the campaign, saves the call script (defaulting to `src/lib/call-script.ts` when `--script` is omitted), uploads the voicemail, and imports the contacts.

The new campaign gets no owners; super-admins see every campaign in `/admin`, so add owners there if a non-super-admin needs to manage it. An existing slug is refused rather than turned into `name-2` — load more contacts into a campaign that already exists with `npm run import-contacts` instead. `campaign-inbox/` is gitignored apart from its README, since contact lists are personal information. See `campaign-inbox/README.md` for the drop-folder instructions themselves.

### Move contacts between campaigns

A contact belongs to exactly one campaign, so `import-contacts` and `new-campaign` skip any row whose `qomon_id` already sits elsewhere rather than silently taking it. When the move is the point — carving a region out of a larger list, say — do it deliberately:

```bash
npm run reassign-contacts -- [--prod] --csv path/to/file.csv --to <campaign-slug> [--confirm]
```

Without `--confirm` it only prints what would happen: how many contacts would move, which campaigns they would leave, how many of those have already been called, and how many rows in the CSV have no contact to move. Re-run with `--confirm` to apply it. (Note the inverted default compared with `migrate --dry-run`: this one takes contacts away from a live campaign, so the safe direction is what you get by not asking.)

Only `contacts.campaign_id` changes. `contacted` travels with the contact, so someone already called is never re-queued by their new campaign, and `call_audit` and `contact_interactions` rows keep pointing at the campaign the call actually happened under — moving a contact doesn't rewrite what a past volunteer did. Contacts already in the target are left alone, and contacts absent from the CSV are never touched.

### Add an admin

Admins are added by hand — there's no self-serve sign-up. An admin still signs in through the normal sign-in form, entering their name and their own password instead of a campaign's; whichever name they type is looked up (case-insensitively) against the `admins` table first. A match is checked only against that admin's own password — it never falls back to a campaign password. Only when no admin has that name is the password checked against every campaign's volunteer password, to sign the volunteer into the matching campaign. An admin session gets an "Admin panel" link in the global nav (`src/components/global-nav.tsx`) on every page, and `/dialer` also redirects any non-volunteer session to `/admin`. `/admin` is where they change their own password and reach the campaigns they manage.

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

### Backfill missing cities

A large share of Qomon contacts carry a postal code but no city — mostly the
national membership import, which arrived with a street and a postal code and
nothing else. This script works the city out from the contacts that already
have one, so the values match the spellings already in the account and no
external postal-code database is involved.

```bash
npm run backfill-city -- path/to/qomon-export.csv [--out <dir>]
```

Export `Qomon ID`, `Postal code` and `City` together, for **all** contacts —
the rows that have a city are what the rows without one are derived from, so a
filtered export makes the result much worse.

It reads a file and writes files. Nothing reaches Qomon or the database until
someone uploads the result. Three CSVs land in `city-backfill/`:

| File | What it is |
|---|---|
| `city-backfill-import.csv` | `Qomon ID,City` — upload this to Qomon after review |
| `city-backfill-review.csv` | the same rows plus how each was derived |
| `city-backfill-unresolved.csv` | blanks it refused to guess, and why |

A city is taken from an exact postal code match first, and only otherwise from
the surrounding FSA — and then only when at least 5 contacts share that FSA and
at least 90% of them agree. Holding out 20% of the contacts that already have a
city and re-deriving it, an exact postal code match was right 72/72; an FSA
backed by 3 contacts got 213/215, with both misses landing on a neighbouring
municipality, while requiring 5 made it 169/169. Rural FSAs (a `0` in the second
position) span several communities, so those fills are flagged `Rural` in the
review CSV — check them first.

Rows it can't resolve are left blank rather than guessed at, on the grounds that
an empty city is visibly missing while a wrong one looks correct. The summary
groups the leftovers by FSA so the biggest gaps are obvious.

### Tag contacts as mobile or landline

Optional, and it costs money. `npm run lookup-line-types` fills `line_type` on each contact
(`mobile`, `landline`, `voip`, `tollfree`, `unknown`) from [Telnyx Number Lookup](https://telnyx.com/pricing/number-lookup),
at $0.0015 per distinct number — about $18 for a 12k list. It needs `TELNYX_API_KEY` in the
target env file, alongside the Supabase credentials.

**Test one number first.** The published Telnyx docs name the response fields but not their
values, so confirm the shape against a phone whose line type you already know before running
the batch:

```bash
npm run lookup-line-types -- --number +15551234567
```

That prints the request URL, the full raw JSON, and how this script reads it. It writes
nothing to the database. If it reports `unknown`, the output says what to change — either the
query parameter (`type[]=carrier` rather than `type=carrier`) or a new entry in `SPELLINGS` in
`scripts/lib/line-type.ts`.

Then the batch, optionally scoped to one campaign:

```bash
npm run lookup-line-types -- --dry-run          # counts and cost, no lookups
npm run lookup-line-types -- <campaign-slug>    # prompts before spending anything
```

| Flag | Effect |
|---|---|
| `--number <e164>` | Single lookup, raw JSON, no database write |
| `--dry-run` | Print how many numbers and what they'd cost, then stop |
| `--yes` | Skip the confirmation prompt |
| `--recheck` | Include contacts already checked (re-bills them) |
| `--limit <n>` | Cap the run at n numbers |
| `--concurrency <n>` | Parallel lookups, default 8 |

Three things keep the bill down and make an interrupted run safe to repeat:

- **Contacts sharing a number are looked up once.** Billing is per number, and a CRM export
  re-lists a household landline under each family member.
- **Each result is written as it arrives**, not batched to the end, and `line_type_checked_at`
  is the resume marker — a re-run only looks at numbers still null, so nothing already paid
  for is bought twice.
- **A rate-limited or 5xx response leaves the number unchecked** so a later run retries it,
  while a permanent 4xx records `unknown` so it is never re-billed. A rejected API key stops
  the run outright rather than failing 12,000 times.

`line_type_raw` stores the provider's own string next to the normalized value, so a mapping
we got wrong is a SQL update rather than another billing run.

Note that no lookup tells you a line is *in service* — only dialing does. This distinguishes
mobile from landline, which matters for SMS; it is not a disconnect scrub.

### Upload the voicemail

Each campaign holds one or more voicemail recordings, managed from its settings page at `/admin/campaigns/[id]` (an owner or super-admin can do this — no Supabase Storage access needed). Each recording has a name, an MP3 (keep it under 10 MB), and one condition over the contact's imported fields — membership status, preferred language, or tags. Values are chosen from checkboxes showing what actually appears in that campaign's contacts, so a rule can't be written against a value that isn't there.

Recordings are evaluated top to bottom when a volunteer drops a voicemail, and the first matching one plays. Every campaign needs a **default** recording — shown last, labelled "Everyone else" — which is where contacts that match no rule go, including contacts with no membership status recorded.

**Upload the default first.** A campaign has either no recordings at all, or exactly one default plus any number of rules; it can never hold rules without a default, so a new campaign's settings page offers only "Everyone else" until that recording exists. For the same reason the default can't be deleted while conditional recordings remain, and can't be converted into a rule. Deleting the default when it is the last recording is allowed — that returns the campaign to having no voicemail configured.

Place a staging call to a real mobile voicemail box after every replacement and listen through to the end. Do this once per recording, not once per campaign.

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

`POST /api/qomon/sync` re-attempts any interaction that doesn't yet have a successful sync log row, and refreshes the cached `qomon_support_levels` list. It's protected by `CRON_SECRET` the same way other cron-triggered routes in this app are. This repo does not currently ship a Vercel Cron schedule wired to it — set one up (or hit the endpoint on your own schedule) before relying on background retries in production.

## 5. Vercel deployment

Create a Vercel project rooted at this `volunteer-dialer` directory. Copy every value from `.env.example` into the Production and Preview environment settings, using separate Supabase/Twilio projects or numbers for staging where practical.

`APP_BASE_URL` must exactly match the public origin Twilio calls, including `https` and without a trailing slash. Twilio signature verification intentionally fails if the origin differs.

Deploy, then confirm this public endpoint is configured in the TwiML App:

- `/api/twilio/browser` — TwiML App browser calls

Recipient status and voicemail completion callback URLs are attached automatically when a call begins.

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

Use **Replace MP3** on the recording you want to change, from that campaign's settings page at `/admin/campaigns/[id]` (an owner or super-admin can do this — no Supabase Storage access needed), then make a staging voicemail call. The application creates a fresh short-lived signed URL for every handoff, so the new recording is used immediately.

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

Rotate `AUTH_SESSION_SECRET` (and redeploy), revoke the Twilio API key, or disable outbound Voice geographic permissions. Rotating the session secret invalidates every existing session immediately; also rotate the affected campaign's volunteer password from its settings page in `/admin` at the same time so no one can simply sign back in. Revoking the API key stops the server from creating or modifying Twilio calls.

## 8. Verification commands

```bash
npm test
npm run lint
npm run typecheck
npm run build
```

The unit/component suite covers Canadian validation, call-state monotonicity, ownership, idempotency, stored-destination dialing, voicemail handoff/failure, conditional voicemail selection, TwiML content, webhook signatures, sign-in interaction (including the required name field), contact claiming, the contact-privacy boundary (only name/donations/member status ever reach the browser), required-feedback submission, the Qomon client, leave-page protection, and the browser call controls.
