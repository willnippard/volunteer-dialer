# Per-campaign forms Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make each campaign's feedback/disposition form independently configurable — its own outcome options, optional support-level/update-needed/notes fields, and campaign-defined custom questions — instead of every campaign sharing one hardcoded form.

**Architecture:** A single `campaigns.form_config` JSONB column holds the whole per-campaign form definition (outcome options, three visibility toggles, custom fields). `contact_interactions` gains a `custom_field_answers` JSONB column storing a self-describing snapshot per answer. The admin campaign-settings page gets one new "Form" card (a structured list editor, same one-save-button UX as the existing call-script card). `FeedbackForm` renders from `formConfig` instead of hardcoded options. `submitInteraction` and the two Qomon sync call sites (immediate + cron retry) validate/resolve against that campaign's config instead of a fixed global constant.

**Tech Stack:** Next.js App Router, TypeScript, Supabase (Postgres + supabase-js), Vitest + Testing Library. No new dependencies — validation is hand-rolled, matching the existing `isContactOutcome`-style pattern.

**Spec:** `docs/superpowers/specs/2026-08-25-per-campaign-forms-design.md`

## Global Constraints

- No new dependency for validation (no zod) — hand-rolled type guards, matching `CONTACT_OUTCOMES`/`isContactOutcome` in `src/lib/contacts/domain.ts`.
- Campaign-authored form content (outcome labels, custom field labels/options) is never translated through the EN/FR toggle — same tier as today's support-level labels and call script.
- No `required` flag on custom fields — all are optional to answer; only outcome stays a hard requirement to submit.
- No drag-and-drop in the admin editor — simple ▲/▼ buttons only.
- Every existing campaign must behave identically until an owner edits its form — `DEFAULT_FORM_CONFIG` reproduces today's fixed five outcomes, all three toggles on, no custom fields, using the exact label text from `en.json`'s `feedbackForm.outcomeOptions` and the exact tag values from today's `OUTCOME_TAG_LABELS` in `src/lib/qomon/sync.ts`.
- Test style: Vitest, repository interfaces mocked/faked in service tests, domain logic tested directly — follow each touched test file's existing conventions exactly.

---

### Task 1: SQL migration

**Files:**
- Create: `supabase/migrations/20260825000000_add_campaign_form_config.sql`

**Interfaces:**
- Produces: `campaigns.form_config` (jsonb, not null, defaulted), `contact_interactions.custom_field_answers` (jsonb, not null, defaulted `[]`). `contact_interactions.outcome` keeps its existing `text not null` type but its old fixed-five check constraint is replaced with a non-blank check.

- [ ] **Step 1: Write the migration**

```sql
alter table public.campaigns
  add column form_config jsonb not null default '{
    "outcomeOptions": [
      {"value": "reached", "label": "Reached", "qomonTag": "contacted"},
      {"value": "voicemail", "label": "Left voicemail", "qomonTag": "left voicemail"},
      {"value": "no_answer", "label": "No answer", "qomonTag": "contacted - no response"},
      {"value": "wrong_number", "label": "Wrong number", "qomonTag": "wrong number"},
      {"value": "do_not_call", "label": "Do not call", "qomonTag": "do not call"}
    ],
    "showSupportLevel": true,
    "showUpdateNeeded": true,
    "showNotes": true,
    "customFields": []
  }'::jsonb;

alter table public.contact_interactions
  add column custom_field_answers jsonb not null default '[]'::jsonb;

alter table public.contact_interactions
  drop constraint contact_interactions_outcome_check;

alter table public.contact_interactions
  add constraint contact_interactions_outcome_not_blank check (length(btrim(outcome)) > 0);
```

- [ ] **Step 2: Verify (if a local database is configured)**

Run: `npm run migrate -- --dry-run`
Expected: lists `20260825000000_add_campaign_form_config.sql` as the one pending migration, with no errors. If `SUPABASE_DB_URL` isn't configured in this environment, skip this check — it'll run for real the first time `npm run migrate` is invoked against a real database, same as every other migration in this repo.

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/20260825000000_add_campaign_form_config.sql
git commit -m "Add campaigns.form_config and contact_interactions.custom_field_answers"
```

---

### Task 2: `src/lib/campaigns/form-config.ts` — types, defaults, and validators

**Files:**
- Create: `src/lib/campaigns/form-config.ts`
- Test: `src/test/campaigns-form-config.test.ts`

**Interfaces:**
- Consumes: `slugify` from `src/lib/campaigns/domain.ts` (`slugify(name: string): string`).
- Produces: `CampaignFormConfig`, `OutcomeOption`, `CustomField`, `CustomFieldType`, `CustomFieldAnswer`, `CUSTOM_FIELD_TYPES`, `DEFAULT_FORM_CONFIG`, `deriveOutcomeValue(label, existing): string`, `isValidFormConfig(value): value is CampaignFormConfig`, `getOutcomeTag(outcome, formConfig): string` (throws if no match), `validateCustomAnswers(rawAnswers, formConfig): ValidateCustomAnswersResult`.

- [ ] **Step 1: Write the failing tests**

```typescript
// src/test/campaigns-form-config.test.ts
import { describe, expect, it } from "vitest";
import {
  DEFAULT_FORM_CONFIG,
  deriveOutcomeValue,
  getOutcomeTag,
  isValidFormConfig,
  validateCustomAnswers,
  type CampaignFormConfig,
} from "@/lib/campaigns/form-config";

describe("DEFAULT_FORM_CONFIG", () => {
  it("is valid", () => {
    expect(isValidFormConfig(DEFAULT_FORM_CONFIG)).toBe(true);
  });
});

describe("deriveOutcomeValue", () => {
  it("slugifies the label", () => {
    expect(deriveOutcomeValue("Left flyer", [])).toBe("left-flyer");
  });

  it("appends a numeric suffix to avoid a collision", () => {
    const existing = [{ value: "left-flyer", label: "Left flyer", qomonTag: "left flyer" }];
    expect(deriveOutcomeValue("Left flyer", existing)).toBe("left-flyer-2");
  });
});

describe("isValidFormConfig", () => {
  it("rejects a config with no outcome options", () => {
    expect(isValidFormConfig({ ...DEFAULT_FORM_CONFIG, outcomeOptions: [] })).toBe(false);
  });

  it("rejects duplicate outcome values", () => {
    const duplicated = [DEFAULT_FORM_CONFIG.outcomeOptions[0], DEFAULT_FORM_CONFIG.outcomeOptions[0]];
    expect(isValidFormConfig({ ...DEFAULT_FORM_CONFIG, outcomeOptions: duplicated })).toBe(false);
  });

  it("rejects an outcome option missing a label or Qomon tag", () => {
    const broken = [{ value: "reached", label: "", qomonTag: "contacted" }];
    expect(isValidFormConfig({ ...DEFAULT_FORM_CONFIG, outcomeOptions: broken })).toBe(false);
  });

  it("rejects a select-type custom field with fewer than two options", () => {
    const config = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [{ id: "f1", type: "single_select", label: "Issue", options: ["Housing"] }],
    };
    expect(isValidFormConfig(config)).toBe(false);
  });

  it("rejects a text field that carries an options array", () => {
    const config = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [{ id: "f1", type: "text", label: "Notes", options: ["a", "b"] }],
    };
    expect(isValidFormConfig(config)).toBe(false);
  });

  it("rejects duplicate custom field ids", () => {
    const config = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [
        { id: "f1", type: "checkbox", label: "A" },
        { id: "f1", type: "checkbox", label: "B" },
      ],
    };
    expect(isValidFormConfig(config)).toBe(false);
  });

  it("accepts a well-formed custom field list", () => {
    const config: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [
        { id: "f1", type: "checkbox", label: "Signed petition?" },
        { id: "f2", type: "single_select", label: "Issue", options: ["Housing", "Transit"] },
      ],
    };
    expect(isValidFormConfig(config)).toBe(true);
  });
});

describe("getOutcomeTag", () => {
  it("returns the matching option's qomonTag", () => {
    expect(getOutcomeTag("reached", DEFAULT_FORM_CONFIG)).toBe("contacted");
  });

  it("throws when no outcome option matches", () => {
    expect(() => getOutcomeTag("not-a-real-outcome", DEFAULT_FORM_CONFIG)).toThrow(
      'No outcome option configured for value "not-a-real-outcome".',
    );
  });
});

describe("validateCustomAnswers", () => {
  const config: CampaignFormConfig = {
    ...DEFAULT_FORM_CONFIG,
    customFields: [
      { id: "petition", type: "checkbox", label: "Signed petition?" },
      { id: "issue", type: "single_select", label: "Top issue", options: ["Housing", "Transit"] },
      { id: "issues", type: "multi_select", label: "All issues", options: ["Housing", "Transit"] },
      { id: "note", type: "text", label: "Anything else?" },
    ],
  };

  it("rejects an answer for an unknown field id", () => {
    const result = validateCustomAnswers([{ fieldId: "nope", value: true }], config);
    expect(result).toEqual({ ok: false, reason: 'Unknown custom field "nope".' });
  });

  it("rejects a non-boolean checkbox value", () => {
    const result = validateCustomAnswers([{ fieldId: "petition", value: "yes" }], config);
    expect(result.ok).toBe(false);
  });

  it("rejects a single-select value outside the field's options", () => {
    const result = validateCustomAnswers([{ fieldId: "issue", value: "Weather" }], config);
    expect(result.ok).toBe(false);
  });

  it("rejects a multi-select value containing an option outside the field's list", () => {
    const result = validateCustomAnswers([{ fieldId: "issues", value: ["Housing", "Weather"] }], config);
    expect(result.ok).toBe(false);
  });

  it("drops an unanswered single-select and multi-select field instead of storing an empty value", () => {
    const result = validateCustomAnswers(
      [
        { fieldId: "issue", value: "" },
        { fieldId: "issues", value: [] },
      ],
      config,
    );
    expect(result).toEqual({ ok: true, answers: [] });
  });

  it("drops a blank text answer but keeps a trimmed one", () => {
    const result = validateCustomAnswers([{ fieldId: "note", value: "   " }], config);
    expect(result).toEqual({ ok: true, answers: [] });
  });

  it("builds a label/type snapshot for each valid answer", () => {
    const result = validateCustomAnswers(
      [
        { fieldId: "petition", value: true },
        { fieldId: "issue", value: "Housing" },
        { fieldId: "issues", value: ["Housing", "Transit"] },
        { fieldId: "note", value: "  Call back later  " },
      ],
      config,
    );
    expect(result).toEqual({
      ok: true,
      answers: [
        { fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true },
        { fieldId: "issue", label: "Top issue", type: "single_select", value: "Housing" },
        { fieldId: "issues", label: "All issues", type: "multi_select", value: ["Housing", "Transit"] },
        { fieldId: "note", label: "Anything else?", type: "text", value: "Call back later" },
      ],
    });
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run src/test/campaigns-form-config.test.ts`
Expected: FAIL — `src/lib/campaigns/form-config.ts` doesn't exist yet.

- [ ] **Step 3: Write the implementation**

```typescript
// src/lib/campaigns/form-config.ts
import { slugify } from "@/lib/campaigns/domain";

export const CUSTOM_FIELD_TYPES = ["checkbox", "single_select", "multi_select", "text"] as const;
export type CustomFieldType = (typeof CUSTOM_FIELD_TYPES)[number];

export interface OutcomeOption {
  value: string;
  label: string;
  qomonTag: string;
}

export interface CustomField {
  id: string;
  type: CustomFieldType;
  label: string;
  options?: string[];
}

export interface CampaignFormConfig {
  outcomeOptions: OutcomeOption[];
  showSupportLevel: boolean;
  showUpdateNeeded: boolean;
  showNotes: boolean;
  customFields: CustomField[];
}

export interface CustomFieldAnswer {
  fieldId: string;
  label: string;
  type: CustomFieldType;
  value: boolean | string | string[];
}

export const DEFAULT_FORM_CONFIG: CampaignFormConfig = {
  outcomeOptions: [
    { value: "reached", label: "Reached", qomonTag: "contacted" },
    { value: "voicemail", label: "Left voicemail", qomonTag: "left voicemail" },
    { value: "no_answer", label: "No answer", qomonTag: "contacted - no response" },
    { value: "wrong_number", label: "Wrong number", qomonTag: "wrong number" },
    { value: "do_not_call", label: "Do not call", qomonTag: "do not call" },
  ],
  showSupportLevel: true,
  showUpdateNeeded: true,
  showNotes: true,
  customFields: [],
};

export function deriveOutcomeValue(label: string, existing: OutcomeOption[]): string {
  const base = slugify(label) || "outcome";
  let value = base;
  let suffix = 2;
  while (existing.some((option) => option.value === value)) {
    value = `${base}-${suffix}`;
    suffix += 1;
  }
  return value;
}

function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function isValidFormConfig(value: unknown): value is CampaignFormConfig {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<CampaignFormConfig>;

  if (!Array.isArray(candidate.outcomeOptions) || candidate.outcomeOptions.length === 0) return false;
  const seenOutcomeValues = new Set<string>();
  for (const raw of candidate.outcomeOptions) {
    if (typeof raw !== "object" || raw === null) return false;
    const option = raw as Partial<OutcomeOption>;
    if (!isNonBlankString(option.value) || !isNonBlankString(option.label) || !isNonBlankString(option.qomonTag)) {
      return false;
    }
    if (seenOutcomeValues.has(option.value)) return false;
    seenOutcomeValues.add(option.value);
  }

  if (typeof candidate.showSupportLevel !== "boolean") return false;
  if (typeof candidate.showUpdateNeeded !== "boolean") return false;
  if (typeof candidate.showNotes !== "boolean") return false;

  if (!Array.isArray(candidate.customFields)) return false;
  const seenFieldIds = new Set<string>();
  for (const raw of candidate.customFields) {
    if (typeof raw !== "object" || raw === null) return false;
    const field = raw as Partial<CustomField>;
    if (!isNonBlankString(field.id) || !isNonBlankString(field.label)) return false;
    if (!field.type || !(CUSTOM_FIELD_TYPES as readonly string[]).includes(field.type)) return false;

    const needsOptions = field.type === "single_select" || field.type === "multi_select";
    if (needsOptions) {
      if (!Array.isArray(field.options) || field.options.length < 2) return false;
      const seenOptions = new Set<string>();
      for (const option of field.options) {
        if (!isNonBlankString(option)) return false;
        if (seenOptions.has(option)) return false;
        seenOptions.add(option);
      }
    } else if (field.options !== undefined) {
      return false;
    }

    if (seenFieldIds.has(field.id)) return false;
    seenFieldIds.add(field.id);
  }

  return true;
}

export function getOutcomeTag(outcome: string, formConfig: CampaignFormConfig): string {
  const match = formConfig.outcomeOptions.find((option) => option.value === outcome);
  if (!match) {
    throw new Error(`No outcome option configured for value "${outcome}".`);
  }
  return match.qomonTag;
}

export type ValidateCustomAnswersResult =
  | { ok: true; answers: CustomFieldAnswer[] }
  | { ok: false; reason: string };

export function validateCustomAnswers(
  rawAnswers: Array<{ fieldId: unknown; value: unknown }>,
  formConfig: CampaignFormConfig,
): ValidateCustomAnswersResult {
  const answers: CustomFieldAnswer[] = [];

  for (const raw of rawAnswers) {
    if (typeof raw.fieldId !== "string") {
      return { ok: false, reason: "Each custom answer needs a fieldId." };
    }
    const field = formConfig.customFields.find((candidate) => candidate.id === raw.fieldId);
    if (!field) {
      return { ok: false, reason: `Unknown custom field "${raw.fieldId}".` };
    }

    if (field.type === "checkbox") {
      if (typeof raw.value !== "boolean") {
        return { ok: false, reason: `"${field.label}" needs a true/false value.` };
      }
      answers.push({ fieldId: field.id, label: field.label, type: field.type, value: raw.value });
    } else if (field.type === "text") {
      if (typeof raw.value !== "string") {
        return { ok: false, reason: `"${field.label}" needs a text value.` };
      }
      const trimmed = raw.value.trim();
      if (trimmed) answers.push({ fieldId: field.id, label: field.label, type: field.type, value: trimmed });
    } else if (field.type === "single_select") {
      if (typeof raw.value !== "string") {
        return { ok: false, reason: `"${field.label}" needs a single selected option.` };
      }
      if (raw.value === "") continue;
      if (!field.options?.includes(raw.value)) {
        return { ok: false, reason: `"${raw.value}" is not a valid option for "${field.label}".` };
      }
      answers.push({ fieldId: field.id, label: field.label, type: field.type, value: raw.value });
    } else {
      if (!Array.isArray(raw.value) || !raw.value.every((entry) => typeof entry === "string")) {
        return { ok: false, reason: `"${field.label}" needs a list of selected options.` };
      }
      if (raw.value.length === 0) continue;
      if (!raw.value.every((entry) => field.options?.includes(entry))) {
        return { ok: false, reason: `One of the selected options is not valid for "${field.label}".` };
      }
      answers.push({ fieldId: field.id, label: field.label, type: field.type, value: raw.value });
    }
  }

  return { ok: true, answers };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run src/test/campaigns-form-config.test.ts`
Expected: PASS, all tests green.

- [ ] **Step 5: Commit**

```bash
git add src/lib/campaigns/form-config.ts src/test/campaigns-form-config.test.ts
git commit -m "Add CampaignFormConfig types and hand-rolled validators"
```

---

### Task 3: `Campaign` domain + `SupabaseCampaignRepository` — carry `formConfig`

**Files:**
- Modify: `src/lib/campaigns/domain.ts`
- Modify: `src/lib/campaigns/supabase-repository.ts`
- Modify: `src/lib/campaigns/service.ts` (interface only — add `updateFormConfig` to `CampaignRepository`)
- Test: `src/test/campaigns-supabase-repository.test.ts`

**Interfaces:**
- Consumes: `CampaignFormConfig`, `DEFAULT_FORM_CONFIG` from `src/lib/campaigns/form-config.ts` (Task 2).
- Produces: `Campaign.formConfig: CampaignFormConfig`; `CampaignRepository.updateFormConfig(campaignId: string, formConfig: CampaignFormConfig): Promise<void>`.

- [ ] **Step 1: Write the failing test**

Add to `src/test/campaigns-supabase-repository.test.ts`:

1. Add this import at the top:
```typescript
import { DEFAULT_FORM_CONFIG } from "@/lib/campaigns/form-config";
```

2. Add `form_config: DEFAULT_FORM_CONFIG,` to the shared `campaignRow` fixture object.
3. Add `formConfig: DEFAULT_FORM_CONFIG,` to the shared `expectedCampaign` fixture object.
4. Add this new describe block at the end of the file:

```typescript
describe("SupabaseCampaignRepository.updateFormConfig", () => {
  it("updates the form_config column", async () => {
    eq.mockResolvedValue({ error: null });
    const repository = new SupabaseCampaignRepository();

    await repository.updateFormConfig("campaign-1", DEFAULT_FORM_CONFIG);

    expect(from).toHaveBeenCalledWith("campaigns");
    expect(update).toHaveBeenCalledWith({ form_config: DEFAULT_FORM_CONFIG });
    expect(eq).toHaveBeenCalledWith("id", "campaign-1");
  });

  it("throws when the update fails", async () => {
    const dbError = new Error("boom");
    eq.mockResolvedValue({ error: dbError });
    const repository = new SupabaseCampaignRepository();

    await expect(repository.updateFormConfig("campaign-1", DEFAULT_FORM_CONFIG)).rejects.toBe(dbError);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run src/test/campaigns-supabase-repository.test.ts`
Expected: FAIL — `formConfig`/`updateFormConfig` don't exist yet, and the existing `create`/`findById` tests fail their `toEqual` assertions since `expectedCampaign` now expects a `formConfig` field the mapper doesn't produce.

- [ ] **Step 3: Implement**

In `src/lib/campaigns/domain.ts`, add the import and field:

```typescript
import type { CampaignFormConfig } from "@/lib/campaigns/form-config";

export interface Campaign {
  id: string;
  name: string;
  slug: string;
  callScript: string;
  formConfig: CampaignFormConfig;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}
```

In `src/lib/campaigns/service.ts`, add to the `CampaignRepository` interface (right after `updateCallScript`):

```typescript
  updateFormConfig(campaignId: string, formConfig: CampaignFormConfig): Promise<void>;
```

and add the matching import at the top: `import type { CampaignFormConfig } from "@/lib/campaigns/form-config";`.

In `src/lib/campaigns/supabase-repository.ts`:

```typescript
import type { CampaignFormConfig } from "@/lib/campaigns/form-config";

interface CampaignRow {
  id: string;
  name: string;
  slug: string;
  call_script: string;
  form_config: CampaignFormConfig;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

const CAMPAIGN_COLUMNS = "id, name, slug, call_script, form_config, is_active, created_at, updated_at";

function toCampaign(row: CampaignRow): Campaign {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    callScript: row.call_script,
    formConfig: row.form_config,
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
```

Add the new method to `SupabaseCampaignRepository`, right after `updateCallScript`:

```typescript
  async updateFormConfig(campaignId: string, formConfig: CampaignFormConfig): Promise<void> {
    const { error } = await this.admin
      .from("campaigns")
      .update({ form_config: formConfig })
      .eq("id", campaignId);
    if (error) throw error;
  }
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run src/test/campaigns-supabase-repository.test.ts`
Expected: PASS.

- [ ] **Step 5: Typecheck**

Run: `npm run typecheck`
Expected: fails only on files not yet touched (`src/lib/campaigns/service.ts`'s other implementers, `admin/campaigns/[id]/page.tsx`, etc. that construct/consume `Campaign` or `CampaignRepository` elsewhere) — confirm the errors are limited to "missing formConfig" / "missing updateFormConfig" in files this task doesn't touch; those are resolved by Tasks 4–5, 9. If any error is outside that expected set, stop and investigate before continuing.

- [ ] **Step 6: Commit**

```bash
git add src/lib/campaigns/domain.ts src/lib/campaigns/supabase-repository.ts src/lib/campaigns/service.ts src/test/campaigns-supabase-repository.test.ts
git commit -m "Carry formConfig on the Campaign domain type and repository"
```

---

### Task 4: `setCampaignFormConfig` in the campaign service

**Files:**
- Modify: `src/lib/campaigns/service.ts`
- Test: `src/test/campaigns-service.test.ts`

**Interfaces:**
- Consumes: `isValidFormConfig`, `CampaignFormConfig` (Task 2); `assertCanManage` (already in this file).
- Produces: `setCampaignFormConfig(campaignId, formConfig, actor, repository): Promise<void>`; `CampaignServiceErrorCode` gains `"INVALID_FORM_CONFIG"`.

- [ ] **Step 1: Write the failing test**

In `src/test/campaigns-service.test.ts`:

1. Add imports:
```typescript
import { DEFAULT_FORM_CONFIG, type CampaignFormConfig } from "@/lib/campaigns/form-config";
```
and add `setCampaignFormConfig` to the existing `import { ... } from "@/lib/campaigns/service"` list.

2. Add `formConfig: DEFAULT_FORM_CONFIG,` to the `makeCampaign()` default object.

3. Add a `formConfigUpdates` tracking field and `updateFormConfig` method to `FakeCampaignRepository`:
```typescript
  formConfigUpdates: Array<{ campaignId: string; formConfig: CampaignFormConfig }> = [];

  async updateFormConfig(campaignId: string, formConfig: CampaignFormConfig): Promise<void> {
    this.formConfigUpdates.push({ campaignId, formConfig });
    const campaign = this.campaigns.get(campaignId);
    if (campaign) this.campaigns.set(campaignId, { ...campaign, formConfig });
  }
```

4. Add this new describe block:
```typescript
describe("setCampaignFormConfig", () => {
  it("updates a valid form config", async () => {
    const repository = new FakeCampaignRepository();
    repository.campaigns.set("campaign-1", makeCampaign());
    repository.ownersByCampaign.set("campaign-1", new Set(["admin-owner"]));

    await setCampaignFormConfig("campaign-1", DEFAULT_FORM_CONFIG, owner, repository);

    expect(repository.formConfigUpdates).toEqual([
      { campaignId: "campaign-1", formConfig: DEFAULT_FORM_CONFIG },
    ]);
  });

  it("rejects an invalid form config", async () => {
    const repository = new FakeCampaignRepository();
    repository.campaigns.set("campaign-1", makeCampaign());
    repository.ownersByCampaign.set("campaign-1", new Set(["admin-owner"]));

    await expect(
      setCampaignFormConfig("campaign-1", { ...DEFAULT_FORM_CONFIG, outcomeOptions: [] }, owner, repository),
    ).rejects.toMatchObject({ code: "INVALID_FORM_CONFIG" });
    expect(repository.formConfigUpdates).toEqual([]);
  });

  it("rejects an admin who doesn't own the campaign", async () => {
    const repository = new FakeCampaignRepository();
    repository.campaigns.set("campaign-1", makeCampaign());

    await expect(
      setCampaignFormConfig("campaign-1", DEFAULT_FORM_CONFIG, stranger, repository),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run src/test/campaigns-service.test.ts`
Expected: FAIL — `setCampaignFormConfig` is not exported yet.

- [ ] **Step 3: Implement**

In `src/lib/campaigns/service.ts`, add `"INVALID_FORM_CONFIG"` to the `CampaignServiceErrorCode` union, add the import `isValidFormConfig` alongside the existing `CampaignFormConfig` type import, and add this function after `setCampaignCallScript`:

```typescript
export async function setCampaignFormConfig(
  campaignId: string,
  formConfig: CampaignFormConfig,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  if (!isValidFormConfig(formConfig)) {
    throw new CampaignServiceError("INVALID_FORM_CONFIG", "That form isn't set up correctly.");
  }
  await repository.updateFormConfig(campaignId, formConfig);
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run src/test/campaigns-service.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/campaigns/service.ts src/test/campaigns-service.test.ts
git commit -m "Add setCampaignFormConfig with form-config validation"
```

---

### Task 5: Admin PATCH route accepts `formConfig`

**Files:**
- Modify: `src/app/api/admin/campaigns/[id]/route.ts`
- Test: `src/test/admin-campaigns-routes.test.ts`

**Interfaces:**
- Consumes: `setCampaignFormConfig` (Task 4).

- [ ] **Step 1: Write the failing test**

In `src/test/admin-campaigns-routes.test.ts`:

1. Add `const setCampaignFormConfig = vi.fn();` alongside the other `vi.fn()` declarations at the top.
2. Add `setCampaignFormConfig,` to the `vi.mock("@/lib/campaigns/service", () => ({ ... }))` object.
3. Add this test after the existing `"PATCH /api/admin/campaigns/[id] renames and updates the call script"` test:

```typescript
  it("PATCH /api/admin/campaigns/[id] updates the form config", async () => {
    getManagedCampaign.mockResolvedValue({ id: "campaign-1" });
    const formConfig = {
      outcomeOptions: [{ value: "reached", label: "Reached", qomonTag: "contacted" }],
      showSupportLevel: true,
      showUpdateNeeded: true,
      showNotes: true,
      customFields: [],
    };

    const response = await patchCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1", { formConfig }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(200);
    expect(setCampaignFormConfig).toHaveBeenCalledWith("campaign-1", formConfig, actor, expect.anything());
  });
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run src/test/admin-campaigns-routes.test.ts`
Expected: FAIL — the route never calls `setCampaignFormConfig`.

- [ ] **Step 3: Implement**

```typescript
// src/app/api/admin/campaigns/[id]/route.ts
import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import type { CampaignFormConfig } from "@/lib/campaigns/form-config";
import {
  getManagedCampaign,
  renameCampaign,
  setCampaignCallScript,
  setCampaignFormConfig,
} from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as
      | { name?: unknown; callScript?: unknown; formConfig?: unknown }
      | null;
    const repository = new SupabaseCampaignRepository();

    if (typeof body?.name === "string") {
      await renameCampaign(id, body.name, actor, repository);
    }
    if (typeof body?.callScript === "string") {
      await setCampaignCallScript(id, body.callScript, actor, repository);
    }
    if (typeof body?.formConfig === "object" && body.formConfig !== null) {
      await setCampaignFormConfig(id, body.formConfig as CampaignFormConfig, actor, repository);
    }

    const campaign = await getManagedCampaign(id, actor, repository);
    return NextResponse.json({ campaign });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run src/test/admin-campaigns-routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/app/api/admin/campaigns/[id]/route.ts src/test/admin-campaigns-routes.test.ts
git commit -m "Let the campaign PATCH route update form_config"
```

---

### Task 6: Campaign-driven outcome/custom-answer validation in `submitInteraction`

This is the core behavioral change and touches the domain type, both repositories that map `contact_interactions` rows, and the service. These can't be split further — none of the touched files type-checks on its own until all of them change together.

**Files:**
- Modify: `src/lib/contacts/domain.ts`
- Modify: `src/lib/contacts/supabase-repository.ts`
- Modify: `src/lib/contacts/service.ts`
- Modify: `src/lib/qomon/supabase-sync-repository.ts`
- Test: `src/test/contacts-service.test.ts`
- Test: `src/test/contacts-supabase-repository.test.ts`
- Test: `src/test/qomon-sync-repository.test.ts`

**Interfaces:**
- Consumes: `CampaignFormConfig`, `CustomFieldAnswer`, `validateCustomAnswers` (Task 2).
- Produces: `ContactInteraction` gains `campaignId: string`, `customFieldAnswers: CustomFieldAnswer[]`; `ContactInteraction.outcome` becomes `string` (the `ContactOutcome`/`CONTACT_OUTCOMES`/`isContactOutcome` exports are removed); `SubmitInteractionInput` gains required `formConfig: CampaignFormConfig` and optional `customAnswers: Array<{ fieldId: unknown; value: unknown }>`; `ContactServiceErrorCode` gains `"INVALID_CUSTOM_ANSWER"`.

- [ ] **Step 1: Replace `src/test/contacts-service.test.ts` with the updated version**

```typescript
import { describe, expect, it } from "vitest";
import { DEFAULT_FORM_CONFIG, type CampaignFormConfig } from "@/lib/campaigns/form-config";
import {
  claimNextContact,
  getContactStats,
  listSupportLevels,
  skipContact,
  submitInteraction,
  type ContactRepository,
  type SupportLevelOption,
} from "@/lib/contacts/service";
import type { Contact, ContactInteraction } from "@/lib/contacts/domain";

const contactId = "44444444-4444-4444-8444-444444444444";
const campaignId = "campaign-1";

const baseContact: Contact = {
  id: contactId,
  qomonId: 555,
  firstName: "Alex",
  lastName: "Chen",
  phoneE164: "+14165550198",
  totalDonations: 120,
  memberStatus: "Member",
  preferredLanguage: "French",
  city: "Kitchener",
  riding: "Kitchener Centre",
  province: "ON",
  tags: [],
  contacted: true,
  contactedAt: "2026-08-18T12:00:00.000Z",
  claimedBy: "Jamie Rivera",
  claimedAt: "2026-08-18T12:00:00.000Z",
};

class FakeContactRepository implements ContactRepository {
  claimResult: Contact | null = baseContact;
  claimCalls: Array<{ volunteerName: string; campaignId: string }> = [];
  supportLevels: SupportLevelOption[] = [{ label: "Strong supporter", qomonOptionId: 9 }];
  inserted: Array<Parameters<ContactRepository["insertInteraction"]>[0]> = [];
  released: Array<{ contactId: string; volunteerName: string }> = [];
  releaseError: Error | null = null;
  stats = { total: 0, contacted: 0 };
  contactCampaignId: string | null = campaignId;

  async claimNext(volunteerName: string, campaignId: string): Promise<Contact | null> {
    this.claimCalls.push({ volunteerName, campaignId });
    return this.claimResult;
  }

  async getCampaignId(): Promise<string | null> {
    return this.contactCampaignId;
  }

  async countByCampaign(): Promise<{ total: number; contacted: number }> {
    return this.stats;
  }

  async insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: string;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
    updateNeeded: boolean;
    updateNeededNotes: string | null;
    dataTeamNotes: string | null;
    customFieldAnswers: ContactInteraction["customFieldAnswers"];
  }): Promise<ContactInteraction> {
    this.inserted.push(input);
    return {
      id: "66666666-6666-4666-8666-666666666666",
      contactId: input.contactId,
      campaignId,
      callId: input.callId,
      volunteerName: input.volunteerName,
      outcome: input.outcome,
      notes: input.notes,
      supportLevel: input.supportLevel,
      updateNeeded: input.updateNeeded,
      updateNeededNotes: input.updateNeededNotes,
      dataTeamNotes: input.dataTeamNotes,
      customFieldAnswers: input.customFieldAnswers,
      createdAt: "2026-08-18T12:05:00.000Z",
    };
  }

  async listActiveSupportLevels(): Promise<SupportLevelOption[]> {
    return this.supportLevels;
  }

  async releaseContact(contactId: string, volunteerName: string): Promise<void> {
    if (this.releaseError) throw this.releaseError;
    this.released.push({ contactId, volunteerName });
  }
}

describe("claimNextContact", () => {
  it("returns the repository's claimed contact and passes the campaign id through", async () => {
    const repository = new FakeContactRepository();
    const result = await claimNextContact("Jamie Rivera", "campaign-1", repository);
    expect(result).toEqual(baseContact);
    expect(repository.claimCalls).toEqual([{ volunteerName: "Jamie Rivera", campaignId: "campaign-1" }]);
  });

  it("returns null when no contact is available", async () => {
    const repository = new FakeContactRepository();
    repository.claimResult = null;
    const result = await claimNextContact("Jamie Rivera", "campaign-1", repository);
    expect(result).toBeNull();
  });
});

describe("getContactStats", () => {
  it("returns the repository's counts", async () => {
    const repository = new FakeContactRepository();
    repository.stats = { total: 40, contacted: 12 };
    expect(await getContactStats("campaign-1", repository)).toEqual({ total: 40, contacted: 12 });
  });
});

describe("submitInteraction", () => {
  it("rejects a malformed contact id", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId: "not-a-uuid",
          campaignId,
          volunteerName: "Jamie Rivera",
          outcome: "reached",
          formConfig: DEFAULT_FORM_CONFIG,
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONTACT_ID" });
  });

  it("rejects a contact that belongs to a different campaign", async () => {
    const repository = new FakeContactRepository();
    repository.contactCampaignId = "campaign-2";

    await expect(
      submitInteraction(
        { contactId, campaignId, volunteerName: "Jamie Rivera", outcome: "reached", formConfig: DEFAULT_FORM_CONFIG },
        repository,
      ),
    ).rejects.toMatchObject({
      code: "INVALID_CONTACT_ID",
      message: "That contact could not be found.",
    });
    expect(repository.inserted).toEqual([]);
  });

  it("rejects a contact that does not exist", async () => {
    const repository = new FakeContactRepository();
    repository.contactCampaignId = null;

    await expect(
      submitInteraction(
        { contactId, campaignId, volunteerName: "Jamie Rivera", outcome: "reached", formConfig: DEFAULT_FORM_CONFIG },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONTACT_ID" });
    expect(repository.inserted).toEqual([]);
  });

  it("rejects an outcome that isn't one of the campaign's configured options", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId,
          campaignId,
          volunteerName: "Jamie Rivera",
          outcome: "not-a-real-outcome",
          formConfig: DEFAULT_FORM_CONFIG,
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_OUTCOME" });
  });

  it("rejects a support level that is not currently active", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId,
          campaignId,
          volunteerName: "Jamie Rivera",
          outcome: "reached",
          formConfig: DEFAULT_FORM_CONFIG,
          supportLevel: "Not a real level",
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_SUPPORT_LEVEL" });
  });

  it("inserts a trimmed interaction with a valid support level", async () => {
    const repository = new FakeContactRepository();
    const result = await submitInteraction(
      {
        contactId,
        campaignId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        formConfig: DEFAULT_FORM_CONFIG,
        notes: "  Great chat  ",
        supportLevel: "Strong supporter",
        callId: "77777777-7777-4777-8777-777777777777",
      },
      repository,
    );

    expect(repository.inserted).toEqual([
      {
        contactId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        notes: "Great chat",
        supportLevel: "Strong supporter",
        callId: "77777777-7777-4777-8777-777777777777",
        updateNeeded: false,
        updateNeededNotes: null,
        dataTeamNotes: null,
        customFieldAnswers: [],
      },
    ]);
    expect(result.outcome).toBe("reached");
  });

  it("stores null notes and support level when omitted", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      { contactId, campaignId, volunteerName: "Jamie Rivera", outcome: "no_answer", formConfig: DEFAULT_FORM_CONFIG },
      repository,
    );

    expect(repository.inserted).toEqual([
      {
        contactId,
        volunteerName: "Jamie Rivera",
        outcome: "no_answer",
        notes: null,
        supportLevel: null,
        callId: null,
        updateNeeded: false,
        updateNeededNotes: null,
        dataTeamNotes: null,
        customFieldAnswers: [],
      },
    ]);
  });

  it("keeps the update-needed detail when the flag is set", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      {
        contactId,
        campaignId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        formConfig: DEFAULT_FORM_CONFIG,
        updateNeeded: true,
        updateNeededNotes: "  Wrong phone number, they gave a new one  ",
        dataTeamNotes: "  Duplicate of another record  ",
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      updateNeeded: true,
      updateNeededNotes: "Wrong phone number, they gave a new one",
      dataTeamNotes: "Duplicate of another record",
    });
  });

  it("drops the update-needed detail when the flag is not set, even if notes were sent", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      {
        contactId,
        campaignId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        formConfig: DEFAULT_FORM_CONFIG,
        updateNeeded: false,
        updateNeededNotes: "Leftover text from an unchecked box",
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      updateNeeded: false,
      updateNeededNotes: null,
    });
  });

  it("nulls the support level, update-needed detail, and notes when their form toggles are off, even if the client sent values", async () => {
    const repository = new FakeContactRepository();
    const formConfig: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      showSupportLevel: false,
      showUpdateNeeded: false,
      showNotes: false,
    };

    await submitInteraction(
      {
        contactId,
        campaignId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        formConfig,
        notes: "Great chat",
        supportLevel: "Strong supporter",
        updateNeeded: true,
        updateNeededNotes: "New phone number",
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      notes: null,
      supportLevel: null,
      updateNeeded: false,
      updateNeededNotes: null,
    });
  });

  it("rejects a custom answer for a field the campaign doesn't define", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId,
          campaignId,
          volunteerName: "Jamie Rivera",
          outcome: "reached",
          formConfig: DEFAULT_FORM_CONFIG,
          customAnswers: [{ fieldId: "nope", value: true }],
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CUSTOM_ANSWER" });
    expect(repository.inserted).toEqual([]);
  });

  it("stores a validated snapshot for each custom answer", async () => {
    const repository = new FakeContactRepository();
    const formConfig: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [{ id: "petition", type: "checkbox", label: "Signed petition?" }],
    };

    await submitInteraction(
      {
        contactId,
        campaignId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        formConfig,
        customAnswers: [{ fieldId: "petition", value: true }],
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      customFieldAnswers: [{ fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true }],
    });
  });
});

describe("skipContact", () => {
  it("releases the contact back to the pool", async () => {
    const repository = new FakeContactRepository();
    await skipContact(contactId, "Jamie Rivera", repository);

    expect(repository.released).toEqual([{ contactId, volunteerName: "Jamie Rivera" }]);
  });

  it("rejects a malformed contact id", async () => {
    const repository = new FakeContactRepository();
    await expect(skipContact("not-a-uuid", "Jamie Rivera", repository)).rejects.toMatchObject({
      code: "INVALID_CONTACT_ID",
    });
    expect(repository.released).toEqual([]);
  });

  it("propagates a repository error (e.g. not claimed by this volunteer)", async () => {
    const repository = new FakeContactRepository();
    repository.releaseError = new Error("not claimed by you");

    await expect(skipContact(contactId, "Jamie Rivera", repository)).rejects.toThrow(
      "not claimed by you",
    );
  });
});

describe("listSupportLevels", () => {
  it("returns the repository's active support levels", async () => {
    const repository = new FakeContactRepository();
    const result = await listSupportLevels(repository);
    expect(result).toEqual([{ label: "Strong supporter", qomonOptionId: 9 }]);
  });
});
```

- [ ] **Step 2: Add `insertInteraction` coverage to `src/test/contacts-supabase-repository.test.ts`**

Add this describe block at the end of the file:

```typescript
describe("SupabaseContactRepository.insertInteraction", () => {
  it("inserts custom_field_answers and maps campaign_id and custom_field_answers back onto the ContactInteraction", async () => {
    const interactionRow = {
      id: "77777777-7777-4777-8777-777777777777",
      contact_id: "44444444-4444-4444-8444-444444444444",
      campaign_id: "campaign-1",
      call_id: null,
      volunteer_name: "Jamie Rivera",
      outcome: "reached",
      notes: "Great chat",
      support_level: "Strong supporter",
      update_needed: false,
      update_needed_notes: null,
      data_team_notes: null,
      custom_field_answers: [
        { fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true },
      ],
      created_at: "2026-08-18T12:05:00.000Z",
    };
    const single = vi.fn().mockResolvedValue({ data: interactionRow, error: null });
    const insertSelect = vi.fn().mockReturnValue({ single });
    const insert = vi.fn().mockReturnValue({ select: insertSelect });
    from.mockReturnValue({ select, insert });

    const repository = new SupabaseContactRepository();
    const result = await repository.insertInteraction({
      contactId: "44444444-4444-4444-8444-444444444444",
      volunteerName: "Jamie Rivera",
      outcome: "reached",
      notes: "Great chat",
      supportLevel: "Strong supporter",
      callId: null,
      updateNeeded: false,
      updateNeededNotes: null,
      dataTeamNotes: null,
      customFieldAnswers: [{ fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true }],
    });

    expect(from).toHaveBeenCalledWith("contact_interactions");
    expect(insert).toHaveBeenCalledWith({
      contact_id: "44444444-4444-4444-8444-444444444444",
      call_id: null,
      volunteer_name: "Jamie Rivera",
      outcome: "reached",
      notes: "Great chat",
      support_level: "Strong supporter",
      update_needed: false,
      update_needed_notes: null,
      data_team_notes: null,
      custom_field_answers: [{ fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true }],
    });
    expect(result).toEqual({
      id: "77777777-7777-4777-8777-777777777777",
      contactId: "44444444-4444-4444-8444-444444444444",
      campaignId: "campaign-1",
      callId: null,
      volunteerName: "Jamie Rivera",
      outcome: "reached",
      notes: "Great chat",
      supportLevel: "Strong supporter",
      updateNeeded: false,
      updateNeededNotes: null,
      dataTeamNotes: null,
      customFieldAnswers: [{ fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true }],
      createdAt: "2026-08-18T12:05:00.000Z",
    });
  });
});
```

- [ ] **Step 3: Add campaign_id/custom_field_answers mapping coverage to `src/test/qomon-sync-repository.test.ts`**

1. Add `campaign_id: "campaign-1",` and `custom_field_answers: [],` to the `makeRow()` helper's default return object.
2. Add this test after the existing `describe("selectUnsyncedInteractions", ...)` tests (inside the same describe block):

```typescript
  it("maps campaign_id and custom_field_answers through to the interaction", () => {
    const row = makeRow("interaction-1", "2026-08-18T12:00:00.000Z", {
      campaign_id: "campaign-2",
      custom_field_answers: [{ fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true }],
    });

    const result = selectUnsyncedInteractions([row], []);

    expect(result[0].interaction.campaignId).toBe("campaign-2");
    expect(result[0].interaction.customFieldAnswers).toEqual([
      { fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true },
    ]);
  });
```

- [ ] **Step 4: Run to verify everything fails**

Run: `npx vitest run src/test/contacts-service.test.ts src/test/contacts-supabase-repository.test.ts src/test/qomon-sync-repository.test.ts`
Expected: FAIL — none of the source files have been changed yet.

- [ ] **Step 5: Implement — `src/lib/contacts/domain.ts`**

Replace the file's `ContactOutcome`/`CONTACT_OUTCOMES`/`isContactOutcome` exports and `ContactInteraction` interface with:

```typescript
import type { CustomFieldAnswer } from "@/lib/campaigns/form-config";

export interface Contact {
  id: string;
  qomonId: number;
  firstName: string;
  lastName: string;
  phoneE164: string;
  totalDonations: number;
  memberStatus: string | null;
  preferredLanguage: string | null;
  city: string | null;
  riding: string | null;
  province: string | null;
  tags: string[];
  contacted: boolean;
  contactedAt: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
}

export interface ContactInteraction {
  id: string;
  contactId: string;
  campaignId: string;
  callId: string | null;
  volunteerName: string;
  outcome: string;
  notes: string | null;
  supportLevel: string | null;
  updateNeeded: boolean;
  updateNeededNotes: string | null;
  // Internal-only: this org's data team, never synced to Qomon (see
  // src/lib/qomon/sync.ts's buildInteractionNotes, which deliberately does
  // not reference this field).
  dataTeamNotes: string | null;
  customFieldAnswers: CustomFieldAnswer[];
  createdAt: string;
}
```

- [ ] **Step 6: Implement — `src/lib/contacts/supabase-repository.ts`**

Update the imports (drop `ContactOutcome`, add `CustomFieldAnswer`):

```typescript
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { CustomFieldAnswer } from "@/lib/campaigns/form-config";
import type { Contact, ContactInteraction } from "@/lib/contacts/domain";
import type { ContactRepository, SupportLevelOption } from "@/lib/contacts/service";
```

Update `InteractionRow` and `toInteraction`:

```typescript
interface InteractionRow {
  id: string;
  contact_id: string;
  campaign_id: string;
  call_id: string | null;
  volunteer_name: string;
  outcome: string;
  notes: string | null;
  support_level: string | null;
  update_needed: boolean;
  update_needed_notes: string | null;
  data_team_notes: string | null;
  custom_field_answers: CustomFieldAnswer[];
  created_at: string;
}

function toInteraction(row: InteractionRow): ContactInteraction {
  return {
    id: row.id,
    contactId: row.contact_id,
    campaignId: row.campaign_id,
    callId: row.call_id,
    volunteerName: row.volunteer_name,
    outcome: row.outcome,
    notes: row.notes,
    supportLevel: row.support_level,
    updateNeeded: row.update_needed,
    updateNeededNotes: row.update_needed_notes,
    dataTeamNotes: row.data_team_notes,
    customFieldAnswers: row.custom_field_answers,
    createdAt: row.created_at,
  };
}
```

Update `insertInteraction`'s param type and insert call:

```typescript
  async insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: string;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
    updateNeeded: boolean;
    updateNeededNotes: string | null;
    dataTeamNotes: string | null;
    customFieldAnswers: CustomFieldAnswer[];
  }): Promise<ContactInteraction> {
    const { data, error } = await this.admin
      .from("contact_interactions")
      .insert({
        contact_id: input.contactId,
        call_id: input.callId,
        volunteer_name: input.volunteerName,
        outcome: input.outcome,
        notes: input.notes,
        support_level: input.supportLevel,
        update_needed: input.updateNeeded,
        update_needed_notes: input.updateNeededNotes,
        data_team_notes: input.dataTeamNotes,
        custom_field_answers: input.customFieldAnswers,
      })
      .select("*")
      .single();
    if (error || !data) throw error || new Error("Interaction insert returned no record");
    return toInteraction(data as InteractionRow);
  }
```

`campaign_id` is deliberately not part of the insert payload — the existing `set_contact_interaction_campaign_id` trigger stamps it from the parent contact automatically (see `docs/superpowers/specs/2026-08-23-campaigns-design.md`), and the `select("*").single()` read-back already picks it up.

- [ ] **Step 7: Implement — `src/lib/contacts/service.ts`**

Update imports and `ContactRepository`/`SubmitInteractionInput`:

```typescript
import { validateCustomAnswers, type CampaignFormConfig, type CustomFieldAnswer } from "@/lib/campaigns/form-config";
import type { Contact, ContactInteraction } from "@/lib/contacts/domain";

export interface SupportLevelOption {
  label: string;
  qomonOptionId: number;
}

export interface SubmitInteractionInput {
  contactId: string;
  campaignId: string;
  volunteerName: string;
  outcome: string;
  formConfig: CampaignFormConfig;
  notes?: string;
  supportLevel?: string;
  callId?: string;
  updateNeeded?: boolean;
  updateNeededNotes?: string;
  dataTeamNotes?: string;
  customAnswers?: Array<{ fieldId: unknown; value: unknown }>;
}

export interface ContactRepository {
  claimNext(volunteerName: string, campaignId: string): Promise<Contact | null>;
  insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: string;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
    updateNeeded: boolean;
    updateNeededNotes: string | null;
    dataTeamNotes: string | null;
    customFieldAnswers: CustomFieldAnswer[];
  }): Promise<ContactInteraction>;
  listActiveSupportLevels(): Promise<SupportLevelOption[]>;
  releaseContact(contactId: string, volunteerName: string): Promise<void>;
  countByCampaign(campaignId: string): Promise<{ total: number; contacted: number }>;
  getCampaignId(contactId: string): Promise<string | null>;
}

export type ContactServiceErrorCode =
  | "INVALID_OUTCOME"
  | "INVALID_SUPPORT_LEVEL"
  | "INVALID_CONTACT_ID"
  | "INVALID_CUSTOM_ANSWER";
```

Replace the body of `submitInteraction` (keep the id/cross-campaign checks unchanged, replace everything from the outcome check onward):

```typescript
  if (!input.formConfig.outcomeOptions.some((option) => option.value === input.outcome)) {
    throw new ContactServiceError("INVALID_OUTCOME", "Choose a call outcome before submitting.");
  }

  let supportLevel: string | null = null;
  if (input.formConfig.showSupportLevel && input.supportLevel) {
    const activeLevels = await repository.listActiveSupportLevels();
    const match = activeLevels.find((level) => level.label === input.supportLevel);
    if (!match) {
      throw new ContactServiceError(
        "INVALID_SUPPORT_LEVEL",
        "That support level is no longer available.",
      );
    }
    supportLevel = match.label;
  }

  const updateNeeded = input.formConfig.showUpdateNeeded ? Boolean(input.updateNeeded) : false;

  const customAnswers = validateCustomAnswers(input.customAnswers || [], input.formConfig);
  if (!customAnswers.ok) {
    throw new ContactServiceError("INVALID_CUSTOM_ANSWER", customAnswers.reason);
  }

  return repository.insertInteraction({
    contactId: input.contactId,
    volunteerName: input.volunteerName,
    outcome: input.outcome,
    notes: input.formConfig.showNotes ? input.notes?.trim() || null : null,
    supportLevel,
    callId: input.callId || null,
    updateNeeded,
    updateNeededNotes: updateNeeded ? input.updateNeededNotes?.trim() || null : null,
    dataTeamNotes: input.dataTeamNotes?.trim() || null,
    customFieldAnswers: customAnswers.answers,
  });
```

- [ ] **Step 8: Implement — `src/lib/qomon/supabase-sync-repository.ts`**

Update imports (drop `ContactOutcome`, add `CustomFieldAnswer`):

```typescript
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { CustomFieldAnswer } from "@/lib/campaigns/form-config";
import type { ContactInteraction } from "@/lib/contacts/domain";
import type { QomonClient, QomonSupportLevelOption } from "@/lib/qomon/client";
import type { QomonSyncLogWriter, TagCache } from "@/lib/qomon/sync";
```

Update `InteractionRow` and `toInteraction`:

```typescript
export interface InteractionRow {
  id: string;
  contact_id: string;
  campaign_id: string;
  call_id: string | null;
  volunteer_name: string;
  outcome: string;
  notes: string | null;
  support_level: string | null;
  update_needed: boolean;
  update_needed_notes: string | null;
  data_team_notes: string | null;
  custom_field_answers: CustomFieldAnswer[];
  created_at: string;
}

export interface SyncLogRow {
  contact_interaction_id: string;
  target: string;
  success: boolean;
}

function toInteraction(row: InteractionRow): ContactInteraction {
  return {
    id: row.id,
    contactId: row.contact_id,
    campaignId: row.campaign_id,
    callId: row.call_id,
    volunteerName: row.volunteer_name,
    outcome: row.outcome,
    notes: row.notes,
    supportLevel: row.support_level,
    updateNeeded: row.update_needed,
    updateNeededNotes: row.update_needed_notes,
    dataTeamNotes: row.data_team_notes,
    customFieldAnswers: row.custom_field_answers,
    createdAt: row.created_at,
  };
}
```

- [ ] **Step 9: Run to verify it passes**

Run: `npx vitest run src/test/contacts-service.test.ts src/test/contacts-supabase-repository.test.ts src/test/qomon-sync-repository.test.ts`
Expected: PASS.

- [ ] **Step 10: Typecheck**

Run: `npm run typecheck`
Expected: remaining errors should only be in `src/lib/qomon/sync.ts`, `src/app/api/contacts/[id]/interactions/route.ts`, and `src/app/api/qomon/sync/route.ts` — all addressed in Tasks 7–8. If anything else fails, stop and investigate.

- [ ] **Step 11: Commit**

```bash
git add src/lib/contacts/domain.ts src/lib/contacts/supabase-repository.ts src/lib/contacts/service.ts src/lib/qomon/supabase-sync-repository.ts src/test/contacts-service.test.ts src/test/contacts-supabase-repository.test.ts src/test/qomon-sync-repository.test.ts
git commit -m "Validate outcome and custom answers against the submitting campaign's form config"
```

---

### Task 7: `qomon/sync.ts` — dynamic outcome tag + custom-answer notes

**Files:**
- Modify: `src/lib/qomon/sync.ts`
- Test: `src/test/qomon-sync.test.ts`

**Interfaces:**
- Consumes: `getOutcomeTag`, `CampaignFormConfig`, `DEFAULT_FORM_CONFIG` (Task 2); `ContactInteraction.campaignId`/`customFieldAnswers` (Task 6).
- Produces: `syncInteractionToQomon(interaction, qomonContactId, targets, client, tagCache, supportLevelOptionId, log, formConfig)` — gains the trailing `formConfig` parameter. `OUTCOME_TAG_LABELS` is removed.

- [ ] **Step 1: Update the test file**

In `src/test/qomon-sync.test.ts`:

1. Add the import: `import { DEFAULT_FORM_CONFIG } from "@/lib/campaigns/form-config";`
2. Add `campaignId: "campaign-1",` and `customFieldAnswers: [],` to the `baseInteraction` fixture object.
3. For each of the file's 11 existing `await syncInteractionToQomon(...)` calls, add `DEFAULT_FORM_CONFIG` as a new final argument (after the existing `log`/`new FakeLog()` argument), e.g. the first call becomes:

```typescript
    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: true },
      client,
      tagCache,
      7,
      log,
      DEFAULT_FORM_CONFIG,
    );
```

Apply the same trailing-argument addition to the other 10 calls (in the tests titled: "adds a second tag and note when the contact is flagged for an update", "does not add the update-needed tag or note when the flag isn't set", "appends the assessed support level to the interaction notes sent to Qomon", "omits the support level line when none was assessed", "still notes the support level even with no free-text notes", "skips the support level call when its target is not requested", "records a failed attempt without throwing when Qomon rejects the interaction", "never calls updateSupportLevel when no option id is resolved, even if requested", "records a failed support_level attempt...", "does not record a support_level attempt when the target is not requested...").

4. Add these three new tests at the end of the `describe("syncInteractionToQomon", ...)` block:

```typescript
  it("resolves the outcome tag from the given form config instead of a fixed default", async () => {
    const client = new FakeQomonClient();
    const tagCache = new FakeTagCache();
    const customConfig = {
      ...DEFAULT_FORM_CONFIG,
      outcomeOptions: [{ value: "reached", label: "Reached", qomonTag: "custom-tag" }],
    };

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: false },
      client,
      tagCache,
      null,
      new FakeLog(),
      customConfig,
    );

    expect(tagCache.calls).toEqual(["custom-tag"]);
  });

  it("records a failed attempt when no outcome option matches the interaction's outcome", async () => {
    const client = new FakeQomonClient();
    const log = new FakeLog();
    const emptyConfig = {
      ...DEFAULT_FORM_CONFIG,
      outcomeOptions: [{ value: "something-else", label: "X", qomonTag: "x" }],
    };

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: false },
      client,
      new FakeTagCache(),
      null,
      log,
      emptyConfig,
    );

    expect(log.attempts).toEqual([
      {
        target: "interaction",
        success: false,
        errorMessage: 'No outcome option configured for value "reached".',
      },
    ]);
  });

  it("appends custom field answers to the synced note", async () => {
    const client = new FakeQomonClient();

    await syncInteractionToQomon(
      {
        ...baseInteraction,
        customFieldAnswers: [
          { fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true },
          { fieldId: "issues", label: "Issues", type: "multi_select", value: ["Housing", "Transit"] },
        ],
      },
      999,
      { interaction: true, supportLevel: false },
      client,
      new FakeTagCache(),
      null,
      new FakeLog(),
      DEFAULT_FORM_CONFIG,
    );

    expect(client.loggedInput?.notes).toBe(
      "Great chat\n\nSupport level: Strong supporter\n\nSigned petition?: Yes\n\nIssues: Housing, Transit",
    );
  });
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run src/test/qomon-sync.test.ts`
Expected: FAIL — `syncInteractionToQomon` doesn't accept a `formConfig` argument yet.

- [ ] **Step 3: Implement**

```typescript
// src/lib/qomon/sync.ts
import { getOutcomeTag, type CampaignFormConfig, type CustomFieldAnswer } from "@/lib/campaigns/form-config";
import type { ContactInteraction } from "@/lib/contacts/domain";
import { QomonApiError, type QomonClient } from "@/lib/qomon/client";

export const UPDATE_NEEDED_TAG_LABEL = "update needed";

export interface SyncTargets {
  interaction: boolean;
  supportLevel: boolean;
}

export interface QomonSyncLogWriter {
  recordAttempt(input: {
    contactInteractionId: string;
    target: "interaction" | "support_level";
    success: boolean;
    httpStatus: number | null;
    errorMessage: string | null;
  }): Promise<void>;
}

export interface TagCache {
  getTagId(label: string): Promise<number>;
}

function formatCustomAnswerValue(answer: CustomFieldAnswer): string {
  if (typeof answer.value === "boolean") return answer.value ? "Yes" : "No";
  if (Array.isArray(answer.value)) return answer.value.join(", ");
  return answer.value;
}

// The interaction comment is the only place a Qomon reviewer sees this
// call's context, so fold in what the volunteer assessed during it (support
// level, update-needed, and any campaign-defined custom questions) rather
// than leaving those as silent field changes with no note explaining them.
function buildInteractionNotes(interaction: ContactInteraction): string | null {
  const parts = [
    interaction.notes,
    interaction.supportLevel ? `Support level: ${interaction.supportLevel}` : null,
    interaction.updateNeeded
      ? interaction.updateNeededNotes
        ? `Update needed: ${interaction.updateNeededNotes}`
        : "Update needed"
      : null,
    ...interaction.customFieldAnswers.map(
      (answer) => `${answer.label}: ${formatCustomAnswerValue(answer)}`,
    ),
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join("\n\n") : null;
}

export async function syncInteractionToQomon(
  interaction: ContactInteraction,
  qomonContactId: number,
  targets: SyncTargets,
  client: QomonClient,
  tagCache: TagCache,
  supportLevelOptionId: number | null,
  log: QomonSyncLogWriter,
  formConfig: CampaignFormConfig,
): Promise<void> {
  if (targets.interaction) {
    try {
      const tagIds = [await tagCache.getTagId(getOutcomeTag(interaction.outcome, formConfig))];
      if (interaction.updateNeeded) {
        tagIds.push(await tagCache.getTagId(UPDATE_NEEDED_TAG_LABEL));
      }
      await client.logInteraction(qomonContactId, {
        outcome: interaction.outcome,
        notes: buildInteractionNotes(interaction),
        volunteerName: interaction.volunteerName,
        occurredAt: new Date(interaction.createdAt),
        tagIds,
      });
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "interaction",
        success: true,
        httpStatus: null,
        errorMessage: null,
      });
    } catch (error) {
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "interaction",
        success: false,
        httpStatus: error instanceof QomonApiError ? error.status : null,
        errorMessage: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }

  if (targets.supportLevel) {
    if (supportLevelOptionId !== null) {
      try {
        await client.updateSupportLevel(qomonContactId, supportLevelOptionId);
        await log.recordAttempt({
          contactInteractionId: interaction.id,
          target: "support_level",
          success: true,
          httpStatus: null,
          errorMessage: null,
        });
      } catch (error) {
        await log.recordAttempt({
          contactInteractionId: interaction.id,
          target: "support_level",
          success: false,
          httpStatus: error instanceof QomonApiError ? error.status : null,
          errorMessage: error instanceof Error ? error.message : "Unknown error",
        });
      }
    } else {
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "support_level",
        success: false,
        httpStatus: null,
        errorMessage: `No matching qomon_support_levels row for label "${interaction.supportLevel}"`,
      });
    }
  }
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run src/test/qomon-sync.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/lib/qomon/sync.ts src/test/qomon-sync.test.ts
git commit -m "Resolve outcome tags from campaign form config and sync custom answers"
```

---

### Task 8: Wire `formConfig` into both Qomon sync call sites

Neither of these route handlers has a dedicated test file today (the campaigns/contacts/qomon service and repository layers carry the tested logic); verify this task via `npm run typecheck` and the full suite.

**Files:**
- Modify: `src/app/api/contacts/[id]/interactions/route.ts`
- Modify: `src/app/api/qomon/sync/route.ts`

**Interfaces:**
- Consumes: `getCampaignOrThrow` (`src/lib/campaigns/service.ts`), `SupabaseCampaignRepository`, `Campaign.formConfig` (Task 3), `submitInteraction`'s new required `formConfig`/`customAnswers` fields (Task 6), `syncInteractionToQomon`'s new `formConfig` parameter (Task 7).

- [ ] **Step 1: Implement — `src/app/api/contacts/[id]/interactions/route.ts`**

```typescript
import { after } from "next/server";
import { requireVolunteerSession } from "@/lib/auth/session";
import { getCampaignOrThrow } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { submitInteraction } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { createQomonClient } from "@/lib/qomon/client";
import { syncInteractionToQomon } from "@/lib/qomon/sync";
import { SupabaseQomonSyncRepository } from "@/lib/qomon/supabase-sync-repository";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireVolunteerSession();
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as
      | {
          outcome?: unknown;
          notes?: unknown;
          supportLevel?: unknown;
          callId?: unknown;
          updateNeeded?: unknown;
          updateNeededNotes?: unknown;
          dataTeamNotes?: unknown;
          customAnswers?: unknown;
        }
      | null;

    const campaign = await getCampaignOrThrow(user.campaignId, new SupabaseCampaignRepository());

    const interaction = await submitInteraction(
      {
        contactId: id,
        campaignId: user.campaignId,
        volunteerName: user.name,
        outcome: typeof body?.outcome === "string" ? body.outcome : "",
        formConfig: campaign.formConfig,
        notes: typeof body?.notes === "string" ? body.notes : undefined,
        supportLevel: typeof body?.supportLevel === "string" ? body.supportLevel : undefined,
        callId: typeof body?.callId === "string" ? body.callId : undefined,
        updateNeeded: body?.updateNeeded === true,
        updateNeededNotes:
          typeof body?.updateNeededNotes === "string" ? body.updateNeededNotes : undefined,
        dataTeamNotes: typeof body?.dataTeamNotes === "string" ? body.dataTeamNotes : undefined,
        customAnswers: Array.isArray(body?.customAnswers)
          ? (body.customAnswers as Array<{ fieldId: unknown; value: unknown }>)
          : undefined,
      },
      new SupabaseContactRepository(),
    );

    // Best-effort Qomon sync. This runs after the response has already been
    // sent so a slow or failing Qomon API never delays or fails the
    // volunteer's feedback submission; the cron retry route picks up
    // anything that doesn't succeed here.
    after(async () => {
      try {
        const client = createQomonClient();
        const syncRepository = new SupabaseQomonSyncRepository(client);
        const qomonContactId = await syncRepository.getQomonContactId(interaction.contactId);
        if (qomonContactId !== null) {
          const supportLevelOptionId = interaction.supportLevel
            ? await syncRepository.getSupportLevelOptionId(interaction.supportLevel)
            : null;
          await syncInteractionToQomon(
            interaction,
            qomonContactId,
            { interaction: true, supportLevel: interaction.supportLevel !== null },
            client,
            syncRepository,
            supportLevelOptionId,
            syncRepository,
            campaign.formConfig,
          );
        } else {
          console.error(
            `[qomon-sync] no qomon contact id for contact ${interaction.contactId} (interaction ${interaction.id}); skipping sync`,
          );
        }
      } catch (error) {
        console.error(
          `[qomon-sync] background sync failed for interaction ${interaction.id} (contact ${interaction.contactId})`,
          error,
        );
      }
    });

    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
```

The `campaign.formConfig` fetched once at the top of the handler is reused for both `submitInteraction`'s validation and the `after()` sync call, so the two can never see a different config than each other within one request.

- [ ] **Step 2: Implement — `src/app/api/qomon/sync/route.ts`**

The cron retry path has no request-scoped campaign already in hand — it processes interactions spanning many campaigns in one run, so it resolves (and caches, per invocation) each interaction's campaign as it goes:

```typescript
import type { Campaign } from "@/lib/campaigns/domain";
import { getCronConfig } from "@/lib/config";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { createQomonClient } from "@/lib/qomon/client";
import { syncInteractionToQomon } from "@/lib/qomon/sync";
import { SupabaseQomonSyncRepository } from "@/lib/qomon/supabase-sync-repository";

async function retryUnsyncedInteractions(request: Request) {
  const { cronSecret } = getCronConfig();
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const client = createQomonClient();
  const syncRepository = new SupabaseQomonSyncRepository(client);
  const campaignRepository = new SupabaseCampaignRepository();
  const campaignCache = new Map<string, Campaign | null>();

  async function getCampaign(campaignId: string): Promise<Campaign | null> {
    if (!campaignCache.has(campaignId)) {
      campaignCache.set(campaignId, await campaignRepository.findById(campaignId));
    }
    return campaignCache.get(campaignId) ?? null;
  }

  const pending = await syncRepository.listUnsyncedInteractions();

  for (const entry of pending) {
    const campaign = await getCampaign(entry.interaction.campaignId);
    if (!campaign) {
      console.error(
        `[qomon-sync] no campaign found for interaction ${entry.interaction.id} (campaign ${entry.interaction.campaignId}); skipping`,
      );
      continue;
    }
    const qomonContactId = await syncRepository.getQomonContactId(entry.interaction.contactId);
    if (qomonContactId === null) continue;
    const supportLevelOptionId = entry.interaction.supportLevel
      ? await syncRepository.getSupportLevelOptionId(entry.interaction.supportLevel)
      : null;
    await syncInteractionToQomon(
      entry.interaction,
      qomonContactId,
      { interaction: entry.needsInteractionSync, supportLevel: entry.needsSupportLevelSync },
      client,
      syncRepository,
      supportLevelOptionId,
      syncRepository,
      campaign.formConfig,
    );
  }

  const levels = await client.listSupportLevels();
  await syncRepository.refreshSupportLevels(levels);

  return Response.json({ retried: pending.length }, { headers: { "Cache-Control": "no-store" } });
}

// Vercel Cron invokes scheduled routes with GET. POST is also exported so the
// route can still be triggered manually (e.g. via curl) the same way as the
// scheduler.
export async function GET(request: Request) {
  return retryUnsyncedInteractions(request);
}

export async function POST(request: Request) {
  return retryUnsyncedInteractions(request);
}
```

- [ ] **Step 3: Run the full suite and typecheck**

Run: `npm run typecheck && npm test`
Expected: both pass with zero errors/failures.

- [ ] **Step 4: Commit**

```bash
git add src/app/api/contacts/[id]/interactions/route.ts src/app/api/qomon/sync/route.ts
git commit -m "Resolve each interaction's campaign form config before syncing to Qomon"
```

---

### Task 9: `CampaignFormEditor` admin component

**Files:**
- Create: `src/components/campaign-form-editor.tsx`
- Modify: `src/app/admin/campaigns/[id]/page.tsx`
- Test: `src/test/campaign-form-editor.test.tsx`

**Interfaces:**
- Consumes: `CampaignFormConfig`, `CustomField`, `CustomFieldType`, `OutcomeOption`, `isValidFormConfig`, `deriveOutcomeValue` (Task 2); `slugify` unused here (kept inside `deriveOutcomeValue`).
- Produces: `<CampaignFormEditor campaignId={string} formConfig={CampaignFormConfig} />`, PATCHing `/api/admin/campaigns/[id]` with `{ formConfig }`.

- [ ] **Step 1: Write the failing tests**

```typescript
// src/test/campaign-form-editor.test.tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignFormEditor } from "@/components/campaign-form-editor";
import { DEFAULT_FORM_CONFIG } from "@/lib/campaigns/form-config";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

describe("CampaignFormEditor", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(fetch).mockResolvedValue(json({ campaign: {} }));
  });

  it("renders the campaign's current outcome options", () => {
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);
    expect(screen.getByDisplayValue("Reached")).toBeInTheDocument();
    expect(screen.getByDisplayValue("contacted")).toBeInTheDocument();
  });

  it("adds a new outcome option row and saves it", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={{ ...DEFAULT_FORM_CONFIG, outcomeOptions: [] }} />);

    await user.click(screen.getByRole("button", { name: "Add outcome" }));
    await user.type(screen.getByLabelText("Outcome 1 label"), "Left flyer");
    await user.type(screen.getByLabelText("Outcome 1 Qomon tag"), "left flyer");
    await user.click(screen.getByRole("button", { name: "Save form" }));

    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/campaigns/campaign-1",
      expect.objectContaining({ method: "PATCH" }),
    );
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(body.formConfig.outcomeOptions).toEqual([
      { value: "left-flyer", label: "Left flyer", qomonTag: "left flyer" },
    ]);
    expect(await screen.findByText("Form saved.")).toBeInTheDocument();
  });

  it("removes an outcome option row", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    await user.click(screen.getAllByRole("button", { name: "Remove" })[0]);

    expect(screen.queryByDisplayValue("Reached")).not.toBeInTheDocument();
  });

  it("disables Save while the outcome list is empty", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    for (const button of screen.getAllByRole("button", { name: "Remove" })) {
      await user.click(button);
    }

    expect(screen.getByRole("button", { name: "Save form" })).toBeDisabled();
  });

  it("adds a custom question with options and saves it", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    await user.click(screen.getByRole("button", { name: "Add question" }));
    await user.selectOptions(screen.getByLabelText("Question 1 type"), "Single choice");
    await user.type(screen.getByLabelText("Question 1 label"), "Top issue");
    await user.clear(screen.getByLabelText("Question 1 options"));
    await user.type(screen.getByLabelText("Question 1 options"), "Housing{enter}Transit");
    await user.click(screen.getByRole("button", { name: "Save form" }));

    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(body.formConfig.customFields).toHaveLength(1);
    expect(body.formConfig.customFields[0]).toMatchObject({
      type: "single_select",
      label: "Top issue",
      options: ["Housing", "Transit"],
    });
  });

  it("toggles the support level, update-needed, and notes visibility flags", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    await user.click(screen.getByRole("checkbox", { name: "Show support level" }));
    await user.click(screen.getByRole("button", { name: "Save form" }));

    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(body.formConfig.showSupportLevel).toBe(false);
  });

  it("shows an error and does not report success when the save fails", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ error: "That form isn't set up correctly." }, 400));
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    await user.click(screen.getByRole("button", { name: "Save form" }));

    expect(await screen.findByText("That form isn't set up correctly.")).toBeInTheDocument();
    expect(screen.queryByText("Form saved.")).not.toBeInTheDocument();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run src/test/campaign-form-editor.test.tsx`
Expected: FAIL — `src/components/campaign-form-editor.tsx` doesn't exist yet.

- [ ] **Step 3: Implement**

```tsx
// src/components/campaign-form-editor.tsx
"use client";

import { FormEvent, useState } from "react";
import {
  deriveOutcomeValue,
  isValidFormConfig,
  type CampaignFormConfig,
  type CustomField,
  type CustomFieldType,
  type OutcomeOption,
} from "@/lib/campaigns/form-config";

const CUSTOM_FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  checkbox: "Yes/No",
  single_select: "Single choice",
  multi_select: "Multiple choice",
  text: "Free text",
};

function move<T>(items: T[], index: number, delta: number): T[] {
  const target = index + delta;
  if (target < 0 || target >= items.length) return items;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function CampaignFormEditor({
  campaignId,
  formConfig,
}: {
  campaignId: string;
  formConfig: CampaignFormConfig;
}) {
  const [config, setConfig] = useState<CampaignFormConfig>(formConfig);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  function clearStatus() {
    setError(null);
    setSuccess(false);
  }

  function addOutcomeOption() {
    clearStatus();
    setConfig((current) => ({
      ...current,
      outcomeOptions: [
        ...current.outcomeOptions,
        { value: deriveOutcomeValue("New outcome", current.outcomeOptions), label: "New outcome", qomonTag: "" },
      ],
    }));
  }

  function updateOutcomeOption(index: number, patch: Partial<Pick<OutcomeOption, "label" | "qomonTag">>) {
    clearStatus();
    setConfig((current) => ({
      ...current,
      outcomeOptions: current.outcomeOptions.map((option, i) => (i === index ? { ...option, ...patch } : option)),
    }));
  }

  function removeOutcomeOption(index: number) {
    clearStatus();
    setConfig((current) => ({
      ...current,
      outcomeOptions: current.outcomeOptions.filter((_, i) => i !== index),
    }));
  }

  function moveOutcomeOption(index: number, delta: number) {
    clearStatus();
    setConfig((current) => ({ ...current, outcomeOptions: move(current.outcomeOptions, index, delta) }));
  }

  function addCustomField() {
    clearStatus();
    setConfig((current) => ({
      ...current,
      customFields: [
        ...current.customFields,
        { id: crypto.randomUUID(), type: "text", label: "New question", options: undefined },
      ],
    }));
  }

  function updateCustomField(index: number, patch: Partial<Omit<CustomField, "id">>) {
    clearStatus();
    setConfig((current) => ({
      ...current,
      customFields: current.customFields.map((field, i) => (i === index ? { ...field, ...patch } : field)),
    }));
  }

  function removeCustomField(index: number) {
    clearStatus();
    setConfig((current) => ({
      ...current,
      customFields: current.customFields.filter((_, i) => i !== index),
    }));
  }

  function moveCustomField(index: number, delta: number) {
    clearStatus();
    setConfig((current) => ({ ...current, customFields: move(current.customFields, index, delta) }));
  }

  const valid = isValidFormConfig(config);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !valid) return;
    setPending(true);
    clearStatus();
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formConfig: config }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not save the form.");
      }
      setSuccess(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the form.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <p className="eyebrow">Outcome options</p>
        {config.outcomeOptions.map((option, index) => (
          <div className="form-editor-row" key={option.value}>
            <input
              aria-label={`Outcome ${index + 1} label`}
              value={option.label}
              onChange={(event) => updateOutcomeOption(index, { label: event.target.value })}
            />
            <input
              aria-label={`Outcome ${index + 1} Qomon tag`}
              value={option.qomonTag}
              onChange={(event) => updateOutcomeOption(index, { qomonTag: event.target.value })}
            />
            <button type="button" onClick={() => moveOutcomeOption(index, -1)} disabled={index === 0}>
              ▲
            </button>
            <button
              type="button"
              onClick={() => moveOutcomeOption(index, 1)}
              disabled={index === config.outcomeOptions.length - 1}
            >
              ▼
            </button>
            <button type="button" onClick={() => removeOutcomeOption(index)}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" className="button" onClick={addOutcomeOption}>
          Add outcome
        </button>
      </div>

      <div className="field-group checkbox-field">
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={config.showSupportLevel}
            onChange={(event) => {
              clearStatus();
              setConfig((current) => ({ ...current, showSupportLevel: event.target.checked }));
            }}
          />
          Show support level
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={config.showUpdateNeeded}
            onChange={(event) => {
              clearStatus();
              setConfig((current) => ({ ...current, showUpdateNeeded: event.target.checked }));
            }}
          />
          Show update needed
        </label>
        <label className="checkbox-label">
          <input
            type="checkbox"
            checked={config.showNotes}
            onChange={(event) => {
              clearStatus();
              setConfig((current) => ({ ...current, showNotes: event.target.checked }));
            }}
          />
          Show notes
        </label>
      </div>

      <div className="field-group">
        <p className="eyebrow">Custom questions</p>
        {config.customFields.map((field, index) => (
          <div className="form-editor-row" key={field.id}>
            <select
              aria-label={`Question ${index + 1} type`}
              value={field.type}
              onChange={(event) => {
                const type = event.target.value as CustomFieldType;
                const needsOptions = type === "single_select" || type === "multi_select";
                updateCustomField(index, { type, options: needsOptions ? field.options || ["", ""] : undefined });
              }}
            >
              {(Object.keys(CUSTOM_FIELD_TYPE_LABELS) as CustomFieldType[]).map((type) => (
                <option key={type} value={type}>
                  {CUSTOM_FIELD_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
            <input
              aria-label={`Question ${index + 1} label`}
              value={field.label}
              onChange={(event) => updateCustomField(index, { label: event.target.value })}
            />
            {field.type === "single_select" || field.type === "multi_select" ? (
              <textarea
                aria-label={`Question ${index + 1} options`}
                value={(field.options || []).join("\n")}
                onChange={(event) => updateCustomField(index, { options: event.target.value.split("\n") })}
              />
            ) : null}
            <button type="button" onClick={() => moveCustomField(index, -1)} disabled={index === 0}>
              ▲
            </button>
            <button
              type="button"
              onClick={() => moveCustomField(index, 1)}
              disabled={index === config.customFields.length - 1}
            >
              ▼
            </button>
            <button type="button" onClick={() => removeCustomField(index)}>
              Remove
            </button>
          </div>
        ))}
        <button type="button" className="button" onClick={addCustomField}>
          Add question
        </button>
      </div>

      {!valid ? (
        <p className="field-error" role="alert">
          Every outcome needs a label and Qomon tag, and every question needs a label (choice questions need at
          least two non-empty options).
        </p>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {success ? <p className="form-message">Form saved.</p> : null}
      <button className="button button--primary" type="submit" disabled={pending || !valid}>
        {pending ? "Saving" : "Save form"}
      </button>
    </form>
  );
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run src/test/campaign-form-editor.test.tsx`
Expected: PASS.

- [ ] **Step 5: Wire into the admin campaign settings page**

In `src/app/admin/campaigns/[id]/page.tsx`, add the import:

```typescript
import { CampaignFormEditor } from "@/components/campaign-form-editor";
```

and add a new card after the "Voicemail" `<section className="admin-card">` block:

```tsx
        <section className="admin-card">
          <h2>Form</h2>
          <CampaignFormEditor campaignId={campaign.id} formConfig={campaign.formConfig} />
        </section>
```

- [ ] **Step 6: Typecheck**

Run: `npm run typecheck`
Expected: PASS with zero errors.

- [ ] **Step 7: Commit**

```bash
git add src/components/campaign-form-editor.tsx src/test/campaign-form-editor.test.tsx src/app/admin/campaigns/[id]/page.tsx
git commit -m "Add the campaign form editor to the admin settings page"
```

---

### Task 10: `FeedbackForm` renders from `formConfig`

**Files:**
- Modify: `src/components/feedback-form.tsx`
- Test: `src/test/feedback-form.test.tsx` (full rewrite)

**Interfaces:**
- Consumes: `CampaignFormConfig`, `DEFAULT_FORM_CONFIG`, `CustomField` (Task 2).
- Produces: `<FeedbackForm onSubmit={...} canSubmit? dictionary? formConfig? />`; `onSubmit`'s input gains `customAnswers: Array<{ fieldId: string; value: boolean | string | string[] }>`.

- [ ] **Step 1: Replace `src/test/feedback-form.test.tsx`**

```typescript
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FeedbackForm } from "@/components/feedback-form";
import { DEFAULT_FORM_CONFIG, type CampaignFormConfig } from "@/lib/campaigns/form-config";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

describe("FeedbackForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(fetch).mockResolvedValue(json({ labels: ["Strong supporter", "Undecided"] }));
  });

  it("loads support level options and blocks submission without an outcome", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(screen.getByText("Choose an outcome before submitting.")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits the chosen outcome, support level, and notes", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.selectOptions(screen.getByLabelText("Support level"), "Strong supporter");
    await user.type(screen.getByLabelText("Notes on call"), "Great chat");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith({
      outcome: "reached",
      notes: "Great chat",
      supportLevel: "Strong supporter",
      updateNeeded: false,
      updateNeededNotes: "",
      customAnswers: [],
    });
  });

  it("shows and submits the update-needed detail once the checkbox is checked", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    expect(screen.queryByLabelText("What needs updating?")).not.toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: "Update needed" }));
    await user.type(screen.getByLabelText("What needs updating?"), "New phone number");
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        updateNeeded: true,
        updateNeededNotes: "New phone number",
      }),
    );
  });

  it("blocks submission and disables the button while the call is still in progress", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} canSubmit={false} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");

    expect(screen.getByRole("button", { name: "Submit and continue" })).toBeDisabled();
    expect(screen.getByText("Available once the call ends.")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("shows an error and stays enabled again when submission fails", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("The feedback could not be submitted."));
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(await screen.findByText("The feedback could not be submitted.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit and continue" })).toBeEnabled();
  });

  it("uses the campaign's own outcome options instead of the defaults", () => {
    const formConfig: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      outcomeOptions: [{ value: "left-flyer", label: "Left a flyer", qomonTag: "left flyer" }],
    };
    render(<FeedbackForm onSubmit={vi.fn()} formConfig={formConfig} />);

    expect(screen.getByRole("option", { name: "Left a flyer" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Reached" })).not.toBeInTheDocument();
  });

  it("hides support level, update-needed, and notes when their toggles are off", () => {
    const formConfig: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      showSupportLevel: false,
      showUpdateNeeded: false,
      showNotes: false,
    };
    render(<FeedbackForm onSubmit={vi.fn()} formConfig={formConfig} />);

    expect(screen.queryByLabelText("Support level")).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Update needed" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Notes on call")).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("renders and submits a checkbox custom field", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    const formConfig: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [{ id: "petition", type: "checkbox", label: "Signed petition?" }],
    };
    render(<FeedbackForm onSubmit={onSubmit} formConfig={formConfig} />);

    await user.click(screen.getByRole("checkbox", { name: "Signed petition?" }));
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ customAnswers: [{ fieldId: "petition", value: true }] }),
    );
  });

  it("renders and submits a single-choice custom field", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    const formConfig: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [{ id: "issue", type: "single_select", label: "Top issue", options: ["Housing", "Transit"] }],
    };
    render(<FeedbackForm onSubmit={onSubmit} formConfig={formConfig} />);

    await user.click(screen.getByRole("radio", { name: "Housing" }));
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ customAnswers: [{ fieldId: "issue", value: "Housing" }] }),
    );
  });

  it("renders and submits a multiple-choice custom field", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    const formConfig: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [{ id: "issues", type: "multi_select", label: "All issues", options: ["Housing", "Transit"] }],
    };
    render(<FeedbackForm onSubmit={onSubmit} formConfig={formConfig} />);

    await user.click(screen.getByRole("checkbox", { name: "Housing" }));
    await user.click(screen.getByRole("checkbox", { name: "Transit" }));
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ customAnswers: [{ fieldId: "issues", value: ["Housing", "Transit"] }] }),
    );
  });

  it("renders and submits a free-text custom field", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    const formConfig: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [{ id: "note", type: "text", label: "Anything else?" }],
    };
    render(<FeedbackForm onSubmit={onSubmit} formConfig={formConfig} />);

    await user.type(screen.getByLabelText("Anything else?"), "Call back Tuesday");
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ customAnswers: [{ fieldId: "note", value: "Call back Tuesday" }] }),
    );
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run src/test/feedback-form.test.tsx`
Expected: FAIL — `FeedbackForm` doesn't accept `formConfig` yet and always renders the hardcoded five outcomes.

- [ ] **Step 3: Implement**

```tsx
// src/components/feedback-form.tsx
"use client";

import { FormEvent, useEffect, useState } from "react";
import { DEFAULT_FORM_CONFIG, type CampaignFormConfig, type CustomField } from "@/lib/campaigns/form-config";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

export type CustomAnswerValue = boolean | string | string[];

interface FeedbackFormProps {
  onSubmit: (input: {
    outcome: string;
    notes: string;
    supportLevel: string;
    updateNeeded: boolean;
    updateNeededNotes: string;
    customAnswers: Array<{ fieldId: string; value: CustomAnswerValue }>;
  }) => Promise<void>;
  // Fields can be filled in while the call is still in progress, but
  // submission is blocked until the call has actually ended so we never
  // reset the dialer out from under a still-connected browser call.
  canSubmit?: boolean;
  dictionary?: Dictionary;
  formConfig?: CampaignFormConfig;
}

function defaultValueForField(field: CustomField): CustomAnswerValue {
  if (field.type === "checkbox") return false;
  if (field.type === "multi_select") return [];
  return "";
}

export function FeedbackForm({
  onSubmit,
  canSubmit = true,
  dictionary = getDictionary(DEFAULT_LOCALE),
  formConfig = DEFAULT_FORM_CONFIG,
}: FeedbackFormProps) {
  const strings = dictionary.feedbackForm;
  const [outcome, setOutcome] = useState("");
  const [notes, setNotes] = useState("");
  const [supportLevel, setSupportLevel] = useState("");
  const [supportLevelOptions, setSupportLevelOptions] = useState<string[]>([]);
  const [updateNeeded, setUpdateNeeded] = useState(false);
  const [updateNeededNotes, setUpdateNeededNotes] = useState("");
  const [customValues, setCustomValues] = useState<Record<string, CustomAnswerValue>>(() =>
    Object.fromEntries(formConfig.customFields.map((field) => [field.id, defaultValueForField(field)])),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!formConfig.showSupportLevel) return;
    let cancelled = false;
    fetch("/api/contacts/support-levels")
      .then((response) => response.json())
      .then((result: { labels?: string[] }) => {
        if (!cancelled) setSupportLevelOptions(result.labels || []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [formConfig.showSupportLevel]);

  function setCustomValue(fieldId: string, value: CustomAnswerValue) {
    setCustomValues((current) => ({ ...current, [fieldId]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    if (!canSubmit) {
      setError(strings.errors.finishCallFirst);
      return;
    }
    if (!outcome) {
      setError(strings.errors.chooseOutcomeFirst);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        outcome,
        notes,
        supportLevel,
        updateNeeded,
        updateNeededNotes,
        customAnswers: formConfig.customFields.map((field) => ({
          fieldId: field.id,
          value: customValues[field.id],
        })),
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : strings.errors.couldNotSubmit);
      setSubmitting(false);
    }
  }

  return (
    <form className="feedback-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="outcome">{strings.outcomeLabel}</label>
        <select
          id="outcome"
          name="outcome"
          value={outcome}
          onChange={(event) => {
            setOutcome(event.target.value);
            setError(null);
          }}
        >
          <option value="">{strings.chooseOutcomeOption}</option>
          {formConfig.outcomeOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {formConfig.showSupportLevel ? (
        <div className="field-group">
          <label htmlFor="support-level">{strings.supportLevelLabel}</label>
          <select
            id="support-level"
            name="support-level"
            value={supportLevel}
            onChange={(event) => setSupportLevel(event.target.value)}
          >
            <option value="">{strings.notAssessedOption}</option>
            {supportLevelOptions.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {formConfig.showUpdateNeeded ? (
        <div className="field-group checkbox-field">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={updateNeeded}
              onChange={(event) => setUpdateNeeded(event.target.checked)}
            />
            {strings.updateNeededLabel}
          </label>
          <p className="field-hint">{strings.updateNeededHint}</p>
        </div>
      ) : null}
      {formConfig.showUpdateNeeded && updateNeeded ? (
        <div className="field-group">
          <label htmlFor="update-needed-notes">{strings.updateNeededNotesLabel}</label>
          <textarea
            id="update-needed-notes"
            name="update-needed-notes"
            value={updateNeededNotes}
            onChange={(event) => setUpdateNeededNotes(event.target.value)}
          />
        </div>
      ) : null}
      {formConfig.showNotes ? (
        <div className="field-group">
          <label htmlFor="notes">{strings.notesLabel}</label>
          <textarea id="notes" name="notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
        </div>
      ) : null}
      {formConfig.customFields.map((field) => (
        <div className="field-group" key={field.id}>
          {field.type === "checkbox" ? (
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={Boolean(customValues[field.id])}
                onChange={(event) => setCustomValue(field.id, event.target.checked)}
              />
              {field.label}
            </label>
          ) : field.type === "text" ? (
            <>
              <label htmlFor={`custom-${field.id}`}>{field.label}</label>
              <textarea
                id={`custom-${field.id}`}
                value={(customValues[field.id] as string) || ""}
                onChange={(event) => setCustomValue(field.id, event.target.value)}
              />
            </>
          ) : field.type === "single_select" ? (
            <fieldset>
              <legend>{field.label}</legend>
              {(field.options || []).map((option) => (
                <label className="checkbox-label" key={option}>
                  <input
                    type="radio"
                    name={`custom-${field.id}`}
                    checked={customValues[field.id] === option}
                    onChange={() => setCustomValue(field.id, option)}
                  />
                  {option}
                </label>
              ))}
            </fieldset>
          ) : (
            <fieldset>
              <legend>{field.label}</legend>
              {(field.options || []).map((option) => {
                const selected = (customValues[field.id] as string[]) || [];
                return (
                  <label className="checkbox-label" key={option}>
                    <input
                      type="checkbox"
                      checked={selected.includes(option)}
                      onChange={(event) =>
                        setCustomValue(
                          field.id,
                          event.target.checked
                            ? [...selected, option]
                            : selected.filter((value) => value !== option),
                        )
                      }
                    />
                    {option}
                  </label>
                );
              })}
            </fieldset>
          )}
        </div>
      ))}
      {error ? (
        <p className="call-error" role="alert">
          {error}
        </p>
      ) : null}
      {!canSubmit && !error ? <p className="form-message">{strings.availableOnceEnded}</p> : null}
      <button className="button button--primary" type="submit" disabled={submitting || !canSubmit}>
        {submitting ? strings.submittingButton : strings.submitButton}
      </button>
    </form>
  );
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run src/test/feedback-form.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/feedback-form.tsx src/test/feedback-form.test.tsx
git commit -m "Render FeedbackForm from the campaign's form config"
```

---

### Task 11: Thread `formConfig` through `Dialer` and the dialer page

**Files:**
- Modify: `src/components/dialer.tsx`
- Modify: `src/app/(volunteer)/dialer/page.tsx`

**Interfaces:**
- Consumes: `Campaign.formConfig` (Task 3), `FeedbackForm`'s new `formConfig` prop and `onSubmit` shape (Task 10).

No dedicated test file exists for `Dialer`'s prop wiring beyond what `feedback-form.test.tsx` and the admin/service tests already cover; verify this task via typecheck and the full suite.

- [ ] **Step 1: Implement — `src/components/dialer.tsx`**

Add the import:

```typescript
import type { CampaignFormConfig } from "@/lib/campaigns/form-config";
```

Add `formConfig` to `Dialer`'s props (both the destructured parameter and its type):

```typescript
export function Dialer({
  device,
  campaignName,
  today,
  callScript,
  voicemailAvailable,
  formConfig,
  dictionary = getDictionary(DEFAULT_LOCALE),
}: {
  device?: VoiceDeviceAdapter;
  campaignName: string;
  today: string;
  callScript: string;
  voicemailAvailable: boolean;
  formConfig: CampaignFormConfig;
  dictionary?: Dictionary;
}) {
```

Update `submitFeedback`'s parameter type and request body:

```typescript
  async function submitFeedback(input: {
    outcome: string;
    notes: string;
    supportLevel: string;
    updateNeeded: boolean;
    updateNeededNotes: string;
    customAnswers: Array<{ fieldId: string; value: boolean | string | string[] }>;
  }) {
    if (!contact) return;
    const response = await fetch(`/api/contacts/${contact.id}/interactions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        outcome: input.outcome,
        notes: input.notes || undefined,
        supportLevel: input.supportLevel || undefined,
        callId: call?.id,
        updateNeeded: input.updateNeeded,
        updateNeededNotes: input.updateNeededNotes || undefined,
        customAnswers: input.customAnswers,
      }),
    });
    const result = await readJson(response);
    if (!response.ok) {
      throw new Error(result.error || strings.errors.feedbackCouldNotBeSubmitted);
    }
    reset();
  }
```

Pass `formConfig` into the rendered `FeedbackForm`:

```tsx
              <FeedbackForm
                onSubmit={submitFeedback}
                canSubmit={phase === "feedback"}
                dictionary={dictionary}
                formConfig={formConfig}
              />
```

- [ ] **Step 2: Implement — `src/app/(volunteer)/dialer/page.tsx`**

Pass `formConfig={campaign.formConfig}` into the rendered `<Dialer>`:

```tsx
  return (
    <Dialer
      campaignName={campaign.name}
      today={today}
      callScript={campaign.callScript}
      voicemailAvailable={voicemailAvailable}
      formConfig={campaign.formConfig}
      dictionary={dictionary}
    />
  );
```

- [ ] **Step 3: Run the full suite and typecheck**

Run: `npm run typecheck && npm test`
Expected: both pass with zero errors/failures — this is the last task, so this is the final green run for the whole feature.

- [ ] **Step 4: Commit**

```bash
git add src/components/dialer.tsx "src/app/(volunteer)/dialer/page.tsx"
git commit -m "Thread the campaign's form config from the dialer page through to FeedbackForm"
```

---

## Manual verification (not automated)

After Task 11, sanity-check the real flow once with a local Supabase project (`npm run dev`):

1. As a super-admin, open `/admin/campaigns/[id]`, confirm the new "Form" card shows the five default outcomes and three checked toggles.
2. Add a custom "Yes/No" question, remove the "Update needed" toggle, and save — confirm the success message and that reloading the page shows the saved state.
3. Sign in as that campaign's volunteer, place a test call, and confirm the feedback form shows the edited set of fields (no update-needed section, the new Yes/No question present) and that submitting it succeeds.
4. If `QOMON_API_KEY` is configured, confirm the Qomon-side interaction note includes the custom answer line.
