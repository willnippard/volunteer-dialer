import {
  isVoicemailMatchField,
  isVoicemailMatchOperator,
  type VoicemailMatchField,
  type VoicemailMatchOperator,
} from "@/phonebank/lib/campaigns/voicemail-rules";

export interface ParsedCondition {
  matchField: VoicemailMatchField | null;
  matchOperator: VoicemailMatchOperator | null;
  matchValues: string[] | null;
}

// Returns a friendly message instead of throwing, so the routes can answer
// with a 400 the admin form can render directly.
export type ParseConditionResult = { ok: true; condition: ParsedCondition } | { ok: false; error: string };

export function parseConditionInput(formData: FormData): ParseConditionResult {
  const rawField = String(formData.get("matchField") || "");

  // An absent field means the catch-all default, which carries no condition.
  if (!rawField) {
    return { ok: true, condition: { matchField: null, matchOperator: null, matchValues: null } };
  }

  if (!isVoicemailMatchField(rawField)) {
    return { ok: false, error: "That field cannot be used in a rule." };
  }

  const rawOperator = String(formData.get("matchOperator") || "");
  if (!isVoicemailMatchOperator(rawOperator)) {
    return { ok: false, error: "Choose how to compare the values." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(String(formData.get("matchValues") || "[]"));
  } catch {
    return { ok: false, error: "Choose at least one value." };
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { ok: false, error: "Choose at least one value." };
  }

  return {
    ok: true,
    condition: {
      matchField: rawField,
      matchOperator: rawOperator,
      matchValues: parsed.map((value) => String(value)),
    },
  };
}

// Shared by both routes: the same duck-typing the previous upload route used.
// request.formData() can hand back a File built against a different global
// registry than the route module's `File` (e.g. under Vitest+jsdom, where
// undici constructs its File from node:buffer while `File` resolves to
// jsdom's class), so `instanceof File` is unreliable across that boundary.
export function isFileLike(value: unknown): value is Blob & { name: string; type: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === "function" &&
    typeof (value as { name?: unknown }).name === "string" &&
    typeof (value as { size?: unknown }).size === "number"
  );
}
