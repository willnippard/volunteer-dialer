export const VOICEMAIL_MATCH_FIELDS = ["member_status", "preferred_language", "tags"] as const;
export type VoicemailMatchField = (typeof VOICEMAIL_MATCH_FIELDS)[number];

export const VOICEMAIL_MATCH_OPERATORS = ["in", "not_in"] as const;
export type VoicemailMatchOperator = (typeof VOICEMAIL_MATCH_OPERATORS)[number];

export function isVoicemailMatchField(value: string): value is VoicemailMatchField {
  return (VOICEMAIL_MATCH_FIELDS as readonly string[]).includes(value);
}

export function isVoicemailMatchOperator(value: string): value is VoicemailMatchOperator {
  return (VOICEMAIL_MATCH_OPERATORS as readonly string[]).includes(value);
}

export interface CampaignVoicemail {
  id: string;
  campaignId: string;
  label: string;
  objectPath: string;
  position: number;
  matchField: VoicemailMatchField | null;
  matchOperator: VoicemailMatchOperator | null;
  matchValues: string[] | null;
}

// Deliberately the three matchable fields and nothing else, so selection can
// never grow a dependency on the full Contact -- and on its phone number,
// which must not spread past the repository.
export interface VoicemailMatchContext {
  memberStatus: string | null;
  preferredLanguage: string | null;
  tags: string[];
}

function fold(value: string): string {
  return value.trim().toLowerCase();
}

// Imported data spells languages inconsistently (en_US, en_CA, "English"), so
// both the contact's value and the rule's values collapse to a language prefix
// before they are compared.
export function normalizeLanguage(value: string): string {
  const folded = fold(value);
  if (folded.startsWith("en")) return "en";
  if (folded.startsWith("fr")) return "fr";
  return folded;
}

function normalizeFor(field: VoicemailMatchField, value: string): string {
  return field === "preferred_language" ? normalizeLanguage(value) : fold(value);
}

// Blank counts as unknown: an import can leave an empty string where a value
// was missing.
function known(value: string | null): string[] | null {
  return value?.trim() ? [value] : null;
}

// Returns null for "unknown", which never satisfies any condition. tags is
// never null; an empty array is a real value meaning "has no tags".
function contactValues(field: VoicemailMatchField, contact: VoicemailMatchContext): string[] | null {
  switch (field) {
    case "member_status":
      return known(contact.memberStatus);
    case "preferred_language":
      return known(contact.preferredLanguage);
    case "tags":
      return contact.tags;
  }
}

export function matchesCondition(
  contact: VoicemailMatchContext,
  voicemail: CampaignVoicemail,
): boolean {
  const { matchField, matchOperator, matchValues } = voicemail;
  if (!matchField || !matchOperator || !matchValues) return false;

  const actual = contactValues(matchField, contact);
  // Asymmetric on purpose: an unknown value is never swept into a not_in
  // bucket by accident. The safe destination for it is always the default.
  if (actual === null) return false;

  const wanted = new Set(matchValues.map((value) => normalizeFor(matchField, value)));
  const overlaps = actual.some((value) => wanted.has(normalizeFor(matchField, value)));
  return matchOperator === "in" ? overlaps : !overlaps;
}

export function selectVoicemail(
  contact: VoicemailMatchContext,
  voicemails: readonly CampaignVoicemail[],
): CampaignVoicemail | null {
  const ordered = [...voicemails].sort((a, b) => a.position - b.position);

  for (const candidate of ordered) {
    if (candidate.matchField === null) continue;
    if (matchesCondition(contact, candidate)) return candidate;
  }

  return ordered.find((candidate) => candidate.matchField === null) || null;
}
