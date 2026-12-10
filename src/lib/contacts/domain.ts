export const CALLBACK_DAYS = [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;

export type CallbackDay = (typeof CALLBACK_DAYS)[number];

export function isCallbackDay(value: string): value is CallbackDay {
  return (CALLBACK_DAYS as readonly string[]).includes(value);
}

export const CALLBACK_TIMES = ["morning", "afternoon", "evening"] as const;

export type CallbackTime = (typeof CALLBACK_TIMES)[number];

export function isCallbackTime(value: string): value is CallbackTime {
  return (CALLBACK_TIMES as readonly string[]).includes(value);
}

export const CONTACT_OUTCOMES = [
  "reached",
  "voicemail",
  "no_answer",
  "wrong_number",
  "do_not_call",
] as const;

export type ContactOutcome = (typeof CONTACT_OUTCOMES)[number];

export function isContactOutcome(value: string): value is ContactOutcome {
  return (CONTACT_OUTCOMES as readonly string[]).includes(value);
}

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
  callId: string | null;
  volunteerName: string;
  outcome: ContactOutcome;
  notes: string | null;
  supportLevel: string | null;
  updateNeeded: boolean;
  updateNeededNotes: string | null;
  callbackRequested: boolean;
  // Empty arrays with callbackRequested = true means "any day/time works" --
  // there's no separate anytime flag, see the migration that added these.
  callbackDays: CallbackDay[];
  callbackTimes: CallbackTime[];
  // Internal-only: this org's data team, never synced to Qomon (see
  // src/lib/qomon/sync.ts's buildInteractionNotes, which deliberately does
  // not reference this field).
  dataTeamNotes: string | null;
  createdAt: string;
}

// Deliberately the three matchable fields and nothing else, so selection can
// never grow a dependency on the full Contact -- and on its phone number,
// which must not spread past the repository.
export interface VoicemailMatchContext {
  memberStatus: string | null;
  preferredLanguage: string | null;
  tags: string[];
}
