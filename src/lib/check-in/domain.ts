import { normalizeCanadianNumber } from "@/lib/phone";

// The one thing the door crew has to get into Qomon. Everything else this
// feature records lives in our own tables and can be reconciled later; this
// tag is what the campaign actually reads afterwards.
export const ATTENDEE_TAG_LABEL = "mike party attendee";

// Names are typed one-handed on a phone at a loud door, so matching is as
// forgiving as we can make it without going fuzzy: accents are folded away
// (a volunteer on an English keyboard still finds "Éloïse"), and hyphens and
// apostrophes split rather than join, so "Schuilenburg" finds
// "Hamelin-Schuilenburg" and "Brien" finds "O'Brien".
export function normalizeSearchQuery(raw: string): string[] {
  return raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

// A single character would match a large slice of 15k contacts and tell the
// door nothing, so the search only runs from two characters on. Two initials
// ("a c") count, because that is a real way to find someone.
export function isSearchable(raw: string): boolean {
  const tokens = normalizeSearchQuery(raw);
  return tokens.join("").length >= 2;
}

// Only meaningful once a registrant tag exists in Qomon: a walk-in who was
// never on the list is not a no-show.
export function countNoShows(registered: number[], checkedIn: number[]): number {
  const present = new Set(checkedIn);
  return registered.filter((qomonId) => !present.has(qomonId)).length;
}

export interface WalkInInput {
  firstName: string;
  lastName: string;
  email: string;
  mobile: string;
  notes: string;
}

export interface WalkIn {
  firstName: string;
  lastName: string;
  email: string | null;
  mobileE164: string | null;
  // Whatever the door needs to remember about this person -- who they came
  // with, what they asked for -- for whoever reconciles them into Qomon later.
  notes: string | null;
}

export type WalkInResult = { ok: true; value: WalkIn } | { ok: false; error: string };

// Someone at the door who isn't in the imported list gets typed in here. We
// insist on a mobile or an email because this row has to become a Qomon
// contact afterwards, and a bare name is not enough to match or create one.
export function validateWalkIn(input: WalkInInput): WalkInResult {
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const email = input.email.trim().toLowerCase();
  const mobile = input.mobile.trim();
  const notes = input.notes.trim();

  if (!firstName) return { ok: false, error: "Enter a first name." };
  if (!lastName) return { ok: false, error: "Enter a last name." };
  if (!email && !mobile) return { ok: false, error: "Enter a mobile number or an email." };

  let mobileE164: string | null = null;
  if (mobile) {
    const phone = normalizeCanadianNumber(mobile);
    if (!phone.ok) return { ok: false, error: phone.reason };
    mobileE164 = phone.e164;
  }

  return {
    ok: true,
    value: { firstName, lastName, email: email || null, mobileE164, notes: notes || null },
  };
}

// Stored on every event_contacts row and matched by event_contact_search with
// '% <token>%'. The leading and trailing spaces are load-bearing: they let that
// pattern treat the first and last words like any other.
export function buildSearchText(firstName: string, lastName: string): string {
  return ` ${normalizeSearchQuery(`${firstName} ${lastName}`).join(" ")} `;
}
