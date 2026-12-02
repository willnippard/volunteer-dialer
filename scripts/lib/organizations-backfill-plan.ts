import { displayName, nameKey } from "../../src/lib/volunteers/name";

// The decisions behind scripts/backfill-organizations.ts, kept free of any
// database access so they can be tested directly.

// One place a volunteer's typed name appears in existing data: a call, an
// interaction, or a contact they claimed.
export interface NameSighting {
  campaignId: string;
  rawName: string;
  seenAt: string | null;
}

export interface VolunteerPlan {
  nameKey: string;
  displayName: string;
  campaignIds: string[];
  lastSeenAt: string | null;
}

// How properly written a spelling looks. Spellings of one name differ only in
// casing, accents and spacing, so the tidiest is the best guess at how the
// volunteer writes it: capitalized words count for it, shouted all-caps words
// against it, and kept accents for it (people drop them when typing fast, not
// the other way round).
function tidiness(spelling: string): number {
  let score = 0;
  for (const word of spelling.split(" ")) {
    const letters = word.replace(/[^\p{L}]/gu, "");
    if (letters.length > 1 && letters === letters.toUpperCase()) score -= 1;
    else if (/^\p{Lu}/u.test(letters)) score += 2;
  }
  if (/[^\x00-\x7F]/.test(spelling)) score += 1;
  return score;
}

// Groups every sighting by normalized name. The display name is the tidiest
// spelling, then the most used, then alphabetical so reruns agree.
export function planVolunteers(sightings: NameSighting[]): VolunteerPlan[] {
  const groups = new Map<
    string,
    { spellings: Map<string, number>; campaignIds: Set<string>; lastSeenAt: string | null }
  >();

  for (const sighting of sightings) {
    const key = nameKey(sighting.rawName);
    if (!key) continue;
    let group = groups.get(key);
    if (!group) {
      group = { spellings: new Map(), campaignIds: new Set(), lastSeenAt: null };
      groups.set(key, group);
    }
    const spelling = displayName(sighting.rawName);
    group.spellings.set(spelling, (group.spellings.get(spelling) || 0) + 1);
    group.campaignIds.add(sighting.campaignId);
    if (sighting.seenAt && (!group.lastSeenAt || sighting.seenAt > group.lastSeenAt)) {
      group.lastSeenAt = sighting.seenAt;
    }
  }

  return [...groups.entries()]
    .map(([key, group]) => ({
      nameKey: key,
      displayName: [...group.spellings.entries()].sort(
        ([a, countA], [b, countB]) => tidiness(b) - tidiness(a) || countB - countA || a.localeCompare(b),
      )[0][0],
      campaignIds: [...group.campaignIds].sort(),
      lastSeenAt: group.lastSeenAt,
    }))
    .sort((a, b) => a.nameKey.localeCompare(b.nameKey));
}

export interface StaffRow {
  id: string;
  name: string;
  isSuperAdmin: boolean;
}

export interface MembershipPlan {
  staffId: string;
  role: "org_admin" | "organizer";
  phonebankSettings: boolean;
  phonebankLaunch: boolean;
}

// Super admins become org admins of the default organization. Campaign owners
// become organizers who can still do what owning a campaign let them do --
// edit its settings and open or close it. Anyone who is neither is left out
// and reported, since they had no campaign access to carry over.
export function planMemberships(
  staff: StaffRow[],
  ownerStaffIds: string[],
): { memberships: MembershipPlan[]; unassigned: StaffRow[] } {
  const owners = new Set(ownerStaffIds);
  const memberships: MembershipPlan[] = [];
  const unassigned: StaffRow[] = [];
  for (const member of staff) {
    if (member.isSuperAdmin) {
      memberships.push({ staffId: member.id, role: "org_admin", phonebankSettings: true, phonebankLaunch: true });
    } else if (owners.has(member.id)) {
      memberships.push({ staffId: member.id, role: "organizer", phonebankSettings: true, phonebankLaunch: true });
    } else {
      unassigned.push(member);
    }
  }
  return { memberships, unassigned };
}
