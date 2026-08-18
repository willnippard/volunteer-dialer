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
- A Twilio project with Programmable Voice, a Canadian voice number, and an API key.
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
2. Add the same origin to Redirect URLs.
3. Configure custom SMTP. Supabase's built-in sender is only for limited testing.
4. Change the Magic Link email template link to:

```html
<a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email&next=/">
  Sign in to the campaign call desk
</a>
```

The application checks the allowlist before asking Supabase to send an email and always shows the same confirmation message, so the approved list is not revealed.

### Upload the voicemail

Upload one MP3 to the private `voicemail` bucket as `central.mp3`, or change the two storage variables in `.env.local`. Keep it under 10 MB. Place a staging call to a real mobile voicemail box after every replacement and listen through to the end.

## 3. Twilio setup

### Shared number

Buy or select one Canadian voice-capable number. Set its incoming voice webhook to:

```text
POST https://dial.example.ca/api/twilio/incoming
```

Incoming callers hear that the number is not monitored and the call ends.

### TwiML App

Create a TwiML App and set its Voice Request URL to:

```text
POST https://dial.example.ca/api/twilio/browser
```

Put the TwiML App SID in `TWILIO_TWIML_APP_SID`.

### API key and permissions

Create a server-side API key that can create, read, and update Programmable Voice calls. Store its SID and secret in Vercel. The Twilio auth token is also required to verify signed webhooks; it must never reach the browser.

In Twilio Voice geographic permissions, enable Canada and disable destinations the campaign does not use. The application also validates Canada server-side, providing two independent controls.

Configure Twilio usage triggers or spending alerts before the pilot. The application caps active sessions, but Twilio alerts protect against account-level misuse outside the application.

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
