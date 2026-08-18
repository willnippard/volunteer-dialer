# Campaign Call Desk

A focused browser dialer for up to 20 approved volunteers. Volunteers paste or type a Canadian number from Qomon, speak through their computer, and can manually hand a voicemail call to one centrally managed MP3. The live conversation is never recorded.

## What is included

- Supabase email-link authentication with an editable approved-user list.
- Canadian-only server validation.
- One shared Twilio outbound number with simultaneous calls.
- Separate browser and recipient call legs joined by a private conference.
- Manual **Leave voicemail** handoff that keeps playing after the volunteer disconnects.
- A 90-day audit of volunteer, destination, timing, duration, result, and voicemail state.
- One active call per volunteer and 20 active calls globally.
- An incoming announcement that the shared number is not monitored.

Qomon remains the source of truth for contacts, notes, outcomes, and do-not-call decisions.

## 1. Local requirements

- Node.js 22 or later.
- A Supabase project.
- A Twilio project with Programmable Voice, a Canadian voice number, and a Standard API key.
- A production email provider connected to Supabase SMTP, such as Resend, Postmark, or SendGrid.

Install and run:

```bash
npm ci
cp .env.example .env.local
npm run dev
```

Microphone access requires `localhost` or HTTPS. Fill in `.env.local` before testing authentication or calls.

## 2. Supabase setup

### Apply the database migration

Apply `supabase/migrations/20260818000000_initial.sql` with the Supabase CLI or paste it into the project's SQL editor. It creates:

- `approved_users`
- `call_audit`
- Atomic call reservation and callback-update functions
- Private `voicemail` storage
- A daily 90-day audit cleanup job

The volunteer role has no direct access to either table. Application server routes use the service-role key after independently validating the signed-in user.

### Add approved volunteers

Use the Supabase Table Editor, or run:

```sql
insert into public.approved_users (email)
values ('volunteer@example.ca');
```

Set `active` to false to stop someone from beginning any new call immediately. The check is repeated on every call-control request, not only at sign-in.

### Configure magic-link email

In Authentication settings:

1. Set the Site URL to the deployed `APP_BASE_URL`.
2. Add `${APP_BASE_URL}/auth/confirm` to Redirect URLs. For local testing, also add `http://localhost:3000/auth/confirm`.
3. Configure custom SMTP. Supabase's built-in sender is limited to project-team addresses and two messages per hour, so it cannot serve the volunteer rollout.
4. Change the Magic Link email template link to:

```html
<a href="{{ .RedirectTo }}?token_hash={{ .TokenHash }}&type=email&next=/">
  Sign in to the campaign call desk
</a>
```

The application checks the allowlist before asking Supabase to send an email and always shows the same confirmation message, so the approved list is not revealed.

### Upload the voicemail

Upload one MP3 to the private `voicemail` bucket as `central.mp3`, or change the two storage variables in `.env.local`. Keep it under 10 MB. Place a staging call to a real mobile voicemail box after every replacement and listen through to the end.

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

### 6. Configure incoming calls to the shared number

Open the shared number under **Phone Numbers → Manage → Active numbers**. In its Voice configuration, set **A call comes in** to **Webhook**:

```text
https://dial.example.ca/api/twilio/incoming
```

Choose **HTTP POST** and save. Do not select the browser TwiML App for this number: incoming callers should reach the separate unmonitored-number announcement and then disconnect.

### 7. Lock outbound calling to Canada

Open **Voice → Settings → Geo permissions**, enable Canada, and disable countries the campaign does not call. The application separately rejects non-Canadian numbers, so this provides an account-level backstop.

### 8. Match the public URL exactly

Set `APP_BASE_URL` to the same public origin used in every Twilio URL, with HTTPS and no trailing slash:

```env
APP_BASE_URL=https://dial.example.ca
```

Twilio signs the exact webhook URL. A mismatch in the scheme, hostname, port, path, or query string will make signature verification fail. `localhost` is not sufficient for Twilio webhooks; use the deployed application or a temporary public HTTPS tunnel for local testing.

Before the pilot, configure Twilio usage triggers or spending alerts. The application caps active sessions, but Twilio alerts protect against account-level misuse outside the application.

## 4. Vercel deployment

Create a Vercel project rooted at this `volunteer-dialer` directory. Copy every value from `.env.example` into the Production and Preview environment settings, using separate Supabase/Twilio projects or numbers for staging where practical.

`APP_BASE_URL` must exactly match the public origin Twilio calls, including `https` and without a trailing slash. Twilio signature verification intentionally fails if the origin differs.

Deploy, then confirm these public endpoints are configured in Twilio:

- `/api/twilio/browser` — TwiML App browser calls
- `/api/twilio/incoming` — shared-number incoming calls

Recipient status and voicemail completion callback URLs are attached automatically when a call begins.

## 5. Pilot checklist

Before inviting all volunteers:

1. Sign in through the real email provider from an approved address.
2. Confirm an unapproved address receives the same visible response but no email.
3. Allow microphone access and complete a live call in Chrome, Edge, Firefox, and Safari.
4. Test busy, rejected, unanswered, and normal hang-up outcomes.
5. Reach real voicemail, wait for the beep, click **Leave voicemail**, close the tab, and confirm the full MP3 arrives.
6. Reload or close the tab during a live call and confirm the browser warning appears and the recipient disconnects.
7. Call the shared number and confirm the unmonitored-number announcement.
8. Run a controlled 20-session test and confirm a twenty-first request receives the capacity message.
9. Confirm `call_audit` has the correct volunteer, E.164 destination, final status, duration, and voicemail state.
10. Confirm no Twilio recording was created.

Real carrier calls, email delivery, and 20-call concurrency cannot be proven by the local automated suite; they require the configured staging services.

## 6. Operations

### Replace the voicemail

Replace `central.mp3` in the private bucket, then make a staging voicemail call. The application creates a fresh short-lived signed URL for every handoff.

### Review recent calls

Use the Supabase Table Editor or:

```sql
select volunteer_email,
       destination_e164,
       created_at,
       connected_duration_seconds,
       status,
       voicemail_state
from public.call_audit
order by created_at desc
limit 100;
```

### Emergency shutdown

Disable all rows in `approved_users`, revoke the Twilio API key, or disable outbound Voice geographic permissions. Disabling users blocks new application calls; revoking the API key stops the server from creating or modifying Twilio calls.

## 7. Verification commands

```bash
npm test
npm run lint
npm run typecheck
npm run build
```

The unit/component suite covers Canadian validation, call-state monotonicity, ownership, idempotency, stored-destination dialing, voicemail handoff/failure, TwiML content, webhook signatures, sign-in interaction, leave-page protection, and the browser call controls.
