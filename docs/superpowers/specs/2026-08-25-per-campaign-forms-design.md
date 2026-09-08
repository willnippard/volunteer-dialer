# Per-campaign forms — Design

## Summary

Campaigns already have their own call script and voicemail recording, but
every campaign shares one fixed feedback/disposition form: the same five
outcome options, the same support-level dropdown, the same update-needed
checkbox, the same notes box — none of it configurable. This design closes
that gap by making the form's outcome options, three built-in optional
fields, and an arbitrary list of campaign-defined custom questions all
per-campaign, while keeping the admin editing experience as simple as the
existing call-script textarea (one config, one save button).

## Goals

- Each campaign can define its own ordered list of call outcomes (label +
  Qomon sync tag), replacing the current hardcoded five.
- Each campaign can independently show or hide the support-level field, the
  update-needed field, and the notes field.
- Each campaign can add its own custom questions (yes/no, single choice,
  multiple choice, or free text), rendered on the volunteer's feedback form
  and stored per submission.
- Existing campaigns are unaffected until an owner explicitly edits their
  form — the migrated default reproduces today's exact behavior.
- Custom answers sync out to Qomon the same way "update needed" already
  does today: appended as text to the existing synced note.

## Non-goals

- No translation of campaign-authored labels/options through the EN/FR
  toggle — same tier as today's support-level labels and call script, which
  are already an explicit i18n non-goal (`2026-08-24-french-i18n-design.md`).
  **Known consequence, accepted rather than silently regressed:** before this
  design, the five outcome options were static app copy pulled from the
  dictionary, so a French-locale volunteer saw translated labels
  ("Rejoint", "Message vocal laissé", ...) on every campaign. Once outcomes
  become campaign-authored data (the whole point of this feature), every
  campaign — including ones an owner never touches — inherits the English
  `DEFAULT_FORM_CONFIG` seed, so an unedited campaign's outcome dropdown
  shows English text inside otherwise-French chrome. This is a real, if
  narrow, regression for FR volunteers on existing/default-config
  campaigns specifically, and it is a direct consequence of this Non-goal,
  not an oversight caught after the fact. No fallback (e.g. matching a
  legacy value against its old dictionary translation) is implemented,
  since it would only help while a label happens to still equal the
  English default, and would silently stop applying the moment an admin
  edits anything — a fragile, hard-to-explain half-measure. If this
  matters in practice, the fix is for someone to set French outcome labels
  on the relevant campaign(s) via the new admin editor; a code-level
  fallback is possible future work if that's not sufficient.
- No `required` flag on custom fields — all custom fields are optional to
  fill in; only outcome stays a hard requirement to submit, as today.
- No drag-and-drop reordering in the admin editor — simple ▲/▼ buttons only.
- No outcome/custom-field breakdown in admin reporting — `getContactStats`
  stays `{total, contacted}`, unchanged by this design.
- No version history of `form_config` — only the current config is stored on
  the campaign row. Submitted custom-field answers keep their own
  label/type snapshot, but there's no way to browse "what the form looked
  like on this date."
- No per-campaign Qomon tag mapping for custom fields beyond note-append —
  if a campaign wants a custom answer to also apply a Qomon tag (like
  update-needed does), that's future work.

## Data model

### `campaigns.form_config` (new JSONB column)

```ts
interface CampaignFormConfig {
  outcomeOptions: { value: string; label: string; qomonTag: string }[]; // ordered, min 1
  showSupportLevel: boolean;
  showUpdateNeeded: boolean;
  showNotes: boolean;
  customFields: {
    id: string;                                  // stable, assigned once (crypto.randomUUID())
    type: "checkbox" | "single_select" | "multi_select" | "text";
    label: string;
    options?: string[];                          // required for the two select types only
  }[];
}
```

Every campaign is seeded with a default `form_config` at migration time (and
for every campaign created afterward) that reproduces today's fixed
behavior exactly: the same five outcomes using the exact label text
currently in `feedbackForm.outcomeOptions` (`en.json`) and the exact tag
values currently in `OUTCOME_TAG_LABELS` (`src/lib/qomon/sync.ts`), all
three toggles `true`, and an empty `customFields` list. A campaign's form
stays identical to today's until an owner edits it.

An outcome option's `value` slug is derived from its label once, **at
creation time only**, and then frozen — editing the label afterward does
not regenerate the slug. This keeps historical `contact_interactions.outcome`
values stable even as display labels change.

Type + default constant + validator live in a new
`src/lib/campaigns/form-config.ts`, following the same hand-rolled-validator
style as `CONTACT_OUTCOMES`/`isContactOutcome` in
`src/lib/contacts/domain.ts` (no new dependency like zod).

### `contact_interactions` changes

- `outcome` stays `text not null`, but
  `contact_interactions_outcome_check` (hardcoded to the five literal
  values) is dropped and replaced with a simple non-blank check, matching
  the style of `campaigns_name_not_blank`. Validity now depends on which
  campaign submitted the row, so it's enforced app-side against that
  campaign's own `outcomeOptions` — the same pattern `support_level`
  already uses against `qomon_support_levels`.
- New `custom_field_answers jsonb not null default '[]'`, storing a
  **snapshot** per answer — `{ fieldId, label, type, value }`, not just
  `{ fieldId, value }` — so a submission stays self-describing even if the
  campaign later renames or deletes that custom field. `value`'s shape
  depends on `type`: `boolean` for checkbox, `string` for text/single
  choice, `string[]` for multiple choice.

`ContactInteraction.outcome`'s TypeScript type changes from the closed
`ContactOutcome` union to `string`, since valid values are now per-campaign
rather than a fixed global set. This removes compile-time exhaustiveness
checking in `qomon/sync.ts` (see below) — the same trade-off
`support_level` already made by being untyped there.

## Admin UI

One new "Form" card on `/admin/campaigns/[id]/page.tsx`, next to Call
script and Voicemail, backed by a new `CampaignFormEditor` client
component. It edits the whole `form_config` object and saves it with a
single "Save form" PATCH to the existing `/api/admin/campaigns/[id]`
route (the same handler `CampaignScriptForm` already uses, extended to
accept a `formConfig` field) — one save button, not per-row saves.

Three grouped sections inside the editor:

1. **Outcome options** — rows of (label input, Qomon-tag input), each with
   a Remove button; "Add option" appends a new row; ▲/▼ buttons reorder.
   At least one option required to save. The `value` slug is derived
   automatically from the label, not a field the admin edits directly.
2. **Three checkboxes** — "Show support level", "Show update-needed",
   "Show notes."
3. **Custom questions** — rows of (type dropdown: Yes/No, Single choice,
   Multiple choice, Free text; label input; and, only for the two choice
   types, a one-option-per-line textarea). Same add/remove/reorder
   controls as outcome options. A new field gets a `crypto.randomUUID()`
   id when added, stable regardless of later label edits.

Validation happens twice: client-side before Save is enabled (non-empty
labels, choice fields need ≥2 non-empty options, no duplicate outcome
labels), and again server-side in the PATCH handler via
`isValidFormConfig()` in `src/lib/campaigns/form-config.ts`, since the
client can't be trusted.

## Volunteer flow

### `FeedbackForm` rendering

`FeedbackForm` stops hardcoding `OUTCOME_OPTIONS` from the dictionary and
instead takes the signed-in volunteer's campaign `formConfig` as a prop,
threaded down the same path `call_script` already takes today
(`(volunteer)/dialer/page.tsx` → `Dialer` → `FeedbackForm`). Static chrome
— the "Outcome" label, submit button text, error messages — stays
translated via the dictionary; only the *content* (outcome option labels,
custom field labels/options) is campaign-authored plain text, per the
Non-goals above.

- Support level / update-needed / notes each render only if their
  `formConfig` toggle is on.
- Custom fields render after notes, in `customFields` array order:
  checkbox → single checkbox; single/multi choice → radio group / checkbox
  group (not a native multi-select, to stay visually consistent with the
  existing update-needed checkbox); text → textarea.
- No custom field is required to submit; only outcome remains a hard
  requirement, matching today's `canSubmit` gating.
- On submit, `FeedbackForm` sends raw `customAnswers: { fieldId, value }[]`
  — no label/type — the server fills those in from its own copy of the
  campaign's config, following the same "never trust the client" pattern
  already used for outcome/support-level validation.

### Submission & validation (`submitInteraction`)

`submitInteraction` (`src/lib/contacts/service.ts`) already loads the
contact's campaign to derive `campaign_id`; it now also uses that
campaign's `formConfig` to:

- validate `outcome` against `formConfig.outcomeOptions` (replacing the
  global `isContactOutcome` check),
- null out `supportLevel`, `updateNeeded`/`updateNeededNotes`, and `notes`
  server-side whenever their toggle is off, regardless of what the client
  sent,
- validate each `customAnswers` entry: `fieldId` must exist in
  `formConfig.customFields`, and the value's shape/options must match that
  field's `type` — unknown `fieldId`s or malformed values are rejected —
  then build the `{fieldId, label, type, value}` snapshot for storage.

The `formConfig` already loaded for validation is captured directly in the
same `after()` closure used to fire the Qomon sync, rather than re-fetched,
so the sync can never use a different config than the one that validated
the submission.

## Qomon sync

`src/lib/qomon/sync.ts`'s hardcoded `OUTCOME_TAG_LABELS: Record<ContactInteraction["outcome"], string>`
is removed. The tag for a synced interaction now comes from
`formConfig.outcomeOptions.find(o => o.value === outcome)?.qomonTag`,
using the same `formConfig` captured at submission time. Custom answers
are appended to the synced note as `"Label: value"` lines (multi-choice
values comma-joined), read directly from the stored
`custom_field_answers` snapshot — no config lookup needed for that part,
since the snapshot is already self-describing.

There are two call sites for `syncInteractionToQomon`, not one: the
immediate best-effort sync fired from `POST /api/contacts/[id]/interactions`
(which has the submitting campaign already in hand), and the cron retry
route (`/api/qomon/sync`) that re-attempts previously-failed syncs read back
via `listUnsyncedInteractions()`. The retry route has no request-scoped
campaign at all — it can be retrying interactions from many different
campaigns in one run — so `ContactInteraction` gains a `campaignId` field
(mirroring the `campaign_id` column the DB already stamps via trigger) and
the retry route resolves each interaction's campaign's `formConfig`
independently, caching lookups per campaign within one invocation to avoid
re-querying the same campaign for every one of its pending interactions.
This means a retried sync uses whatever `formConfig` is current at retry
time, not a stale copy from when the interaction was originally submitted —
appropriate for a retry, since a tag rename between submission and a later
successful retry should use the corrected mapping.

## Migration

No backfill script is needed — every existing campaign gets a
`form_config` default that reproduces its current behavior exactly, so
there's no divergent state to reconcile (unlike the original campaigns
migration, which had real production data to carry over).

One SQL migration:

- `alter table campaigns add column form_config jsonb not null default <seeded default described above>;`
- `alter table contact_interactions add column custom_field_answers jsonb not null default '[]';`
- `alter table contact_interactions drop constraint contact_interactions_outcome_check;`
  replaced with a simple non-blank check.

App-layer changes:

- New `src/lib/campaigns/form-config.ts` (type, default constant,
  validator, slug-derivation helper).
- `src/lib/contacts/domain.ts`: `ContactInteraction.outcome` becomes
  `string`; `CONTACT_OUTCOMES`/`isContactOutcome` removed (their role is
  now per-campaign validation in `service.ts`).
- `src/lib/campaigns/domain.ts` / `supabase-repository.ts`: `Campaign`
  gains `formConfig`; `CAMPAIGN_COLUMNS` includes `form_config`.
- `src/app/api/admin/campaigns/[id]/route.ts`: PATCH handler accepts and
  validates a `formConfig` field.
- New `src/components/campaign-form-editor.tsx`, wired into
  `/admin/campaigns/[id]/page.tsx`.
- `src/components/feedback-form.tsx`: takes `formConfig` prop, renders
  conditionally, submits `customAnswers`.
- `src/lib/contacts/service.ts`: `submitInteraction` validation and
  snapshot-building described above.
- `src/lib/contacts/supabase-repository.ts`: interaction insert includes
  `custom_field_answers`.
- `src/lib/qomon/sync.ts`: dynamic tag lookup and custom-answer note
  lines, described above.

## Testing

Same style as the existing suite (Vitest; repository interfaces mocked in
service tests; domain logic tested directly):

- `form-config.ts`: default-config shape, `isValidFormConfig` accepting
  and rejecting malformed configs (empty outcome list, duplicate values,
  missing options on a select-type field), slug-derivation and freezing
  behavior.
- `contacts/service.ts` (`submitInteraction`): outcome validated against a
  campaign-config test double instead of the old global constant;
  hidden-field nulling when a toggle is off even if the client sends a
  value; custom-answer validation (unknown `fieldId` rejected, value shape
  mismatch rejected, multi-choice value outside the field's options
  rejected).
- `qomon/sync.ts`: tag resolution via `formConfig` instead of the removed
  `Record`; custom-answer note-line ordering and formatting.
- `CampaignFormEditor` (new): add/remove/reorder for both outcome options
  and custom fields; client-side validation blocking Save on empty labels
  or too-few options; PATCH payload shape.
- `FeedbackForm`: conditional rendering per toggle; each custom field type
  renders and round-trips its value correctly; submitted `customAnswers`
  match what was filled in.
- Real Qomon API calls and live storage stay manual, per the existing
  pilot checklist in the README — unchanged by this design.
