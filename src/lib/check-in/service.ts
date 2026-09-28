import {
  ATTENDEE_TAG_LABEL,
  isSearchable,
  normalizeSearchQuery,
  validateWalkIn,
  type WalkIn,
  type WalkInInput,
} from "@/lib/check-in/domain";

// Enough rows to cover a common surname without turning the door screen into
// an endless scroll. Anyone past this refines the search instead.
const SEARCH_LIMIT = 50;

// What a Qomon reviewer sees on the interaction. The tag is the machine-
// readable part; this is the human one.
const CHECK_IN_TITLE = "Checked in at the door";

// Mirrors CallServiceError / ContactServiceError: a message meant for the
// person at the door, which safeErrorResponse turns into a 400 rather than a
// generic 500.
export class CheckInServiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckInServiceError";
  }
}

export interface DoorCandidate {
  id: string;
  qomonId: number | null;
  firstName: string;
  lastName: string;
  city: string | null;
  membershipStatus: string | null;
  registered: boolean;
  // From the separate membership lookup, not from anything on the roster row.
  isMember: boolean;
  checkedInAt: string | null;
  checkedInBy: string | null;
}

export interface PendingQomonPush {
  checkInId: string;
  qomonId: number | null;
  checkedInBy: string;
  checkedInAt: string;
}

export interface CheckInRepository {
  searchContacts(tokens: string[], eventKey: string, limit: number): Promise<DoorCandidate[]>;
  // Returns only the ids it actually inserted, so callers can tell a fresh
  // check-in from a re-tap without a second query.
  checkIn(eventKey: string, contactIds: string[], staffName: string): Promise<string[]>;
  createWalkIn(walkIn: WalkIn): Promise<DoorCandidate>;
  listPendingQomonPushes(eventKey: string): Promise<PendingQomonPush[]>;
  markPushed(checkInId: string): Promise<void>;
  markPushFailed(checkInId: string, error: string): Promise<void>;
}

export interface CheckInQomonClient {
  logInteraction(qomonContactId: number, input: unknown): Promise<void>;
  findOrCreateTag(label: string): Promise<{ id: number }>;
}

export async function searchForDoor(
  query: string,
  eventKey: string,
  repository: CheckInRepository,
): Promise<DoorCandidate[]> {
  if (!isSearchable(query)) return [];
  return repository.searchContacts(normalizeSearchQuery(query), eventKey, SEARCH_LIMIT);
}

export async function checkInPeople(
  eventKey: string,
  contactIds: string[],
  staffName: string,
  repository: CheckInRepository,
): Promise<{ checkedIn: string[]; alreadyCheckedIn: string[] }> {
  const name = staffName.trim();
  if (!name) throw new CheckInServiceError("Enter your name before checking anyone in.");
  if (contactIds.length === 0) throw new CheckInServiceError("Select at least one person.");

  const inserted = await repository.checkIn(eventKey, contactIds, name);
  const insertedSet = new Set(inserted);
  return {
    checkedIn: inserted,
    alreadyCheckedIn: contactIds.filter((id) => !insertedSet.has(id)),
  };
}

export async function addWalkIn(
  input: WalkInInput,
  eventKey: string,
  staffName: string,
  repository: CheckInRepository,
): Promise<DoorCandidate> {
  const validated = validateWalkIn(input);
  if (!validated.ok) throw new CheckInServiceError(validated.error);

  const created = await repository.createWalkIn(validated.value);
  await checkInPeople(eventKey, [created.id], staffName, repository);
  return created;
}

// Runs behind the door, never in front of it: every failure is recorded on the
// row and retried on the next pass, so a Qomon outage costs the campaign a
// later re-run and costs the door nothing.
export async function pushCheckInsToQomon(
  eventKey: string,
  repository: CheckInRepository,
  client: CheckInQomonClient,
): Promise<{ pushed: number; failed: number }> {
  const pending = await repository.listPendingQomonPushes(eventKey);
  if (pending.length === 0) return { pushed: 0, failed: 0 };

  // One lookup for the whole batch -- the tag id is the same for everyone, and
  // asking per person would multiply the calls that can fail.
  const tag = await client.findOrCreateTag(ATTENDEE_TAG_LABEL);

  let pushed = 0;
  let failed = 0;
  for (const entry of pending) {
    if (entry.qomonId === null) {
      // A walk-in typed in at the door. There is no Qomon contact to attach an
      // interaction to yet, so this waits for the contact to be created.
      await repository.markPushFailed(
        entry.checkInId,
        "No Qomon contact yet — walk-in must be created in Qomon first",
      );
      failed += 1;
      continue;
    }

    try {
      await client.logInteraction(entry.qomonId, {
        outcome: CHECK_IN_TITLE,
        notes: null,
        volunteerName: entry.checkedInBy,
        occurredAt: new Date(entry.checkedInAt),
        tagIds: [tag.id],
        // Verified against the live API: Qomon accepts only
        // email, letter, call, meeting, sms or donation, and 422s anything
        // else. "meeting" is the honest fit for greeting someone at a door;
        // "call" would pollute the dialer's own interaction data.
        type: "meeting",
      });
      await repository.markPushed(entry.checkInId);
      pushed += 1;
    } catch (error) {
      await repository.markPushFailed(
        entry.checkInId,
        error instanceof Error ? error.message : "Unknown error",
      );
      failed += 1;
    }
  }

  return { pushed, failed };
}
