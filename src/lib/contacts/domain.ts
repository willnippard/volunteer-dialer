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
  createdAt: string;
}
