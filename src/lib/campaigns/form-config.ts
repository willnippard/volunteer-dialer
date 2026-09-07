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
