# README hand-off: conditional voicemails (Task 9, Step 8)

Task 9's brief asked for a direct edit to `README.md`, but the repository owner has
~120 lines of their own uncommitted work in that file right now, and there is no way
to commit our hunk without sweeping theirs into our history (controller Ruling 3).
So `README.md` was left untouched. Below is the finished replacement text for the
three spots the brief specifies — paste each block in over the section it names.
Line numbers are from `README.md` as of this hand-off (commit `bf46ec4`); they will
drift once your own edits land, so match by heading/sentence, not by number.

---

## 1. Replace the "Upload the voicemail" section (currently `README.md:298-300`)

Current heading and body:

```
### Upload the voicemail

Each campaign has its own voicemail recording, uploaded as an MP3 from its settings page at `/admin/campaigns/[id]` (an owner or super-admin can do this — no Supabase Storage access needed). Keep it under 10 MB. Place a staging call to a real mobile voicemail box after every replacement and listen through to the end.
```

Replace the body (keep the `### Upload the voicemail` heading as-is) with:

```
Each campaign holds one or more voicemail recordings, managed from its settings page at `/admin/campaigns/[id]` (an owner or super-admin can do this — no Supabase Storage access needed). Each recording has a name, an MP3 (keep it under 10 MB), and one condition over the contact's imported fields — membership status, preferred language, or tags. Values are chosen from checkboxes showing what actually appears in that campaign's contacts, so a rule can't be written against a value that isn't there.

Recordings are evaluated top to bottom when a volunteer drops a voicemail, and the first matching one plays. Every campaign needs a **default** recording — shown last, labelled "Everyone else" — which is where contacts that match no rule go, including contacts with no membership status recorded.

**Upload the default first.** A campaign has either no recordings at all, or exactly one default plus any number of rules; it can never hold rules without a default, so a new campaign's settings page offers only "Everyone else" until that recording exists. For the same reason the default can't be deleted while conditional recordings remain, and can't be converted into a rule. Deleting the default when it is the last recording is allowed — that returns the campaign to having no voicemail configured.

Place a staging call to a real mobile voicemail box after every replacement and listen through to the end. Do this once per recording, not once per campaign.
```

---

## 2. Replace the "Replace the voicemail" section (currently `README.md:442-444`)

Current heading and body:

```
### Replace the voicemail

Upload a new MP3 from that campaign's settings page at `/admin/campaigns/[id]` (an owner or super-admin can do this — no Supabase Storage access needed), then make a staging voicemail call. The application creates a fresh short-lived signed URL for every handoff, so the new recording is used immediately.
```

Replace only the "Upload a new MP3..." clause (keep the heading and the rest of the
sentence about signed URLs, which is still accurate):

```
### Replace the voicemail

Use **Replace MP3** on the recording you want to change, from that campaign's settings page at `/admin/campaigns/[id]` (an owner or super-admin can do this — no Supabase Storage access needed), then make a staging voicemail call. The application creates a fresh short-lived signed URL for every handoff, so the new recording is used immediately.
```

---

## 3. Extend the test-coverage paragraph (currently `README.md:486`)

Current sentence:

```
The unit/component suite covers Canadian validation, call-state monotonicity, ownership, idempotency, stored-destination dialing, voicemail handoff/failure, TwiML content, webhook signatures, sign-in interaction (including the required name field), contact claiming, the contact-privacy boundary (only name/donations/member status ever reach the browser), required-feedback submission, the Qomon client, leave-page protection, and the browser call controls.
```

Replace with (adds "conditional voicemail selection" after "voicemail handoff/failure"):

```
The unit/component suite covers Canadian validation, call-state monotonicity, ownership, idempotency, stored-destination dialing, voicemail handoff/failure, conditional voicemail selection, TwiML content, webhook signatures, sign-in interaction (including the required name field), contact claiming, the contact-privacy boundary (only name/donations/member status ever reach the browser), required-feedback submission, the Qomon client, leave-page protection, and the browser call controls.
```

---

## 4. `scripts/new-campaign.ts` — the one thing this branch leaves broken for you

This is your untracked work-in-progress, so the branch deliberately did not touch it.
It is the single remaining `npm run typecheck` error:

```
scripts/new-campaign.ts:7 - error TS2724: '"../src/lib/campaigns/voicemail"' has no
exported member named 'voicemailObjectPath'. Did you mean 'newVoicemailObjectPath'?
```

**A plain rename makes it compile and leaves it silently broken.** The migration seeds a
default `campaign_voicemails` row only for campaigns that existed when it ran, so a
campaign this script creates afterwards has ZERO rows. The script would upload the MP3
and report success, but: the volunteer dialer computes "voicemail available" from the
rows, so the Leave-voicemail button would be disabled for that whole campaign; the drop
route would refuse; and the admin page would show no recordings, leaving the uploaded
object orphaned with nothing pointing at it.

Recommended change — insert the row, then upload:

```ts
import { newVoicemailObjectPath } from "../src/lib/campaigns/voicemail";

const voicemailId = crypto.randomUUID();
const objectPath = newVoicemailObjectPath(campaign.id, voicemailId);

// Row before object, matching the admin create route: a row with no audio shows as
// "No MP3 uploaded" and is fixable with Replace MP3, whereas an object with no row
// is invisible.
await admin.from("campaign_voicemails").insert({
  id: voicemailId,
  campaign_id: campaign.id,
  label: "Default",
  object_path: objectPath,
  position: 0,
  // match_field / match_operator / match_values stay NULL -- this is the default
  // recording, the one unmatched contacts fall to.
});

// then upload the MP3 to objectPath
```

Preferred over renaming to `legacyVoicemailObjectPath` because new campaigns then never
touch the legacy `${campaignId}.mp3` path at all, and the failure mode inverts to the
recoverable one. Your existing "upload it from /admin" fallback message stays accurate:
with zero rows the admin Add form correctly offers only "Everyone else (default)".
