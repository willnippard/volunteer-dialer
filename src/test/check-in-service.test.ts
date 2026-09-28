import { describe, expect, it, vi } from "vitest";
import { ATTENDEE_TAG_LABEL } from "@/lib/check-in/domain";
import {
  addWalkIn,
  checkInPeople,
  pushCheckInsToQomon,
  searchForDoor,
  type CheckInRepository,
  type DoorCandidate,
  type PendingQomonPush,
} from "@/lib/check-in/service";

const EVENT = "mike-party-registration";

function candidate(overrides: Partial<DoorCandidate> = {}): DoorCandidate {
  return {
    id: "c1",
    qomonId: 168235051,
    firstName: "Avalon",
    lastName: "Nicholls",
    city: "Kitchener",
    membershipStatus: null,
    registered: false,
    isMember: false,
    checkedInAt: null,
    checkedInBy: null,
    ...overrides,
  };
}

function fakeRepository(overrides: Partial<CheckInRepository> = {}): CheckInRepository {
  return {
    searchContacts: vi.fn().mockResolvedValue([]),
    checkIn: vi.fn().mockResolvedValue([]),
    createWalkIn: vi.fn().mockResolvedValue(candidate({ id: "walk-1", qomonId: null })),
    listPendingQomonPushes: vi.fn().mockResolvedValue([]),
    markPushed: vi.fn().mockResolvedValue(undefined),
    markPushFailed: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe("searchForDoor", () => {
  it("returns nothing for a one-character query without querying the database", async () => {
    const repository = fakeRepository();

    expect(await searchForDoor("a", EVENT, repository)).toEqual([]);
    expect(repository.searchContacts).not.toHaveBeenCalled();
  });

  it("passes accent-folded tokens to the repository", async () => {
    const found = [candidate()];
    const repository = fakeRepository({ searchContacts: vi.fn().mockResolvedValue(found) });

    expect(await searchForDoor("Éloïse Nicholls", EVENT, repository)).toEqual(found);
    expect(repository.searchContacts).toHaveBeenCalledWith(["eloise", "nicholls"], EVENT, 50);
  });
});

describe("checkInPeople", () => {
  it("refuses a blank staff name so every check-in is attributable", async () => {
    const repository = fakeRepository();

    await expect(checkInPeople(EVENT, ["c1"], "  ", repository)).rejects.toThrow(
      "Enter your name before checking anyone in.",
    );
    expect(repository.checkIn).not.toHaveBeenCalled();
  });

  it("refuses an empty selection", async () => {
    const repository = fakeRepository();

    await expect(checkInPeople(EVENT, [], "Samm", repository)).rejects.toThrow(
      "Select at least one person.",
    );
  });

  it("checks in a whole family in one call, trimming the staff name", async () => {
    const repository = fakeRepository({ checkIn: vi.fn().mockResolvedValue(["c1", "c2", "c3"]) });

    const result = await checkInPeople(EVENT, ["c1", "c2", "c3"], " Samm ", repository);

    expect(repository.checkIn).toHaveBeenCalledWith(EVENT, ["c1", "c2", "c3"], "Samm");
    expect(result).toEqual({ checkedIn: ["c1", "c2", "c3"], alreadyCheckedIn: [] });
  });

  it("reports a re-tapped person as already checked in rather than failing the batch", async () => {
    // The repository inserts with ON CONFLICT DO NOTHING, so a person who was
    // already checked in simply does not come back as newly inserted.
    const repository = fakeRepository({ checkIn: vi.fn().mockResolvedValue(["c2"]) });

    const result = await checkInPeople(EVENT, ["c1", "c2"], "Samm", repository);

    expect(result).toEqual({ checkedIn: ["c2"], alreadyCheckedIn: ["c1"] });
  });
});

describe("addWalkIn", () => {
  it("rejects an unreachable walk-in before writing anything", async () => {
    const repository = fakeRepository();

    await expect(
      addWalkIn(
        { firstName: "Duncan", lastName: "Clemens", email: "", mobile: "", notes: "" },
        EVENT,
        "Samm",
        repository,
      ),
    ).rejects.toThrow("Enter a mobile number or an email.");
    expect(repository.createWalkIn).not.toHaveBeenCalled();
  });

  it("creates the contact and checks them in straight away", async () => {
    const created = candidate({ id: "walk-1", qomonId: null, firstName: "Duncan" });
    const repository = fakeRepository({
      createWalkIn: vi.fn().mockResolvedValue(created),
      checkIn: vi.fn().mockResolvedValue(["walk-1"]),
    });

    const result = await addWalkIn(
      { firstName: "Duncan", lastName: "Clemens", email: "", mobile: "6135550102", notes: "Came with the Nicholls family." },
      EVENT,
      "Samm",
      repository,
    );

    expect(repository.createWalkIn).toHaveBeenCalledWith({
      firstName: "Duncan",
      lastName: "Clemens",
      email: null,
      mobileE164: "+16135550102",
      notes: "Came with the Nicholls family.",
    });
    expect(repository.checkIn).toHaveBeenCalledWith(EVENT, ["walk-1"], "Samm");
    expect(result).toEqual(created);
  });
});

describe("pushCheckInsToQomon", () => {
  function pending(overrides: Partial<PendingQomonPush> = {}): PendingQomonPush {
    return {
      checkInId: "ci1",
      qomonId: 168235051,
      checkedInBy: "Samm",
      checkedInAt: "2026-09-28T23:15:00.000Z",
      ...overrides,
    };
  }

  it("logs a Qomon interaction carrying the attendee tag", async () => {
    const repository = fakeRepository({
      listPendingQomonPushes: vi.fn().mockResolvedValue([pending()]),
    });
    const client = {
      logInteraction: vi.fn().mockResolvedValue(undefined),
      findOrCreateTag: vi.fn().mockResolvedValue({ id: 77 }),
    };

    await pushCheckInsToQomon(EVENT, repository, client);

    expect(client.findOrCreateTag).toHaveBeenCalledWith(ATTENDEE_TAG_LABEL);
    expect(client.logInteraction).toHaveBeenCalledWith(
      168235051,
      expect.objectContaining({
        volunteerName: "Samm",
        occurredAt: new Date("2026-09-28T23:15:00.000Z"),
        tagIds: [77],
      }),
    );
    expect(repository.markPushed).toHaveBeenCalledWith("ci1");
  });

  it("looks the tag up once no matter how many people are pushed", async () => {
    const repository = fakeRepository({
      listPendingQomonPushes: vi
        .fn()
        .mockResolvedValue([pending(), pending({ checkInId: "ci2", qomonId: 2 })]),
    });
    const client = {
      logInteraction: vi.fn().mockResolvedValue(undefined),
      findOrCreateTag: vi.fn().mockResolvedValue({ id: 77 }),
    };

    await pushCheckInsToQomon(EVENT, repository, client);

    expect(client.findOrCreateTag).toHaveBeenCalledTimes(1);
    expect(client.logInteraction).toHaveBeenCalledTimes(2);
  });

  it("records a Qomon failure and keeps going instead of breaking the door", async () => {
    const repository = fakeRepository({
      listPendingQomonPushes: vi
        .fn()
        .mockResolvedValue([pending(), pending({ checkInId: "ci2", qomonId: 2 })]),
    });
    const client = {
      logInteraction: vi
        .fn()
        .mockRejectedValueOnce(new Error("Qomon 500"))
        .mockResolvedValueOnce(undefined),
      findOrCreateTag: vi.fn().mockResolvedValue({ id: 77 }),
    };

    const result = await pushCheckInsToQomon(EVENT, repository, client);

    expect(repository.markPushFailed).toHaveBeenCalledWith("ci1", "Qomon 500");
    expect(repository.markPushed).toHaveBeenCalledWith("ci2");
    expect(result).toEqual({ pushed: 1, failed: 1 });
  });

  it("leaves a walk-in who has no Qomon contact yet for a later pass", async () => {
    const repository = fakeRepository({
      listPendingQomonPushes: vi.fn().mockResolvedValue([pending({ qomonId: null })]),
    });
    const client = {
      logInteraction: vi.fn().mockResolvedValue(undefined),
      findOrCreateTag: vi.fn().mockResolvedValue({ id: 77 }),
    };

    const result = await pushCheckInsToQomon(EVENT, repository, client);

    expect(client.logInteraction).not.toHaveBeenCalled();
    expect(repository.markPushed).not.toHaveBeenCalled();
    expect(repository.markPushFailed).toHaveBeenCalledWith(
      "ci1",
      "No Qomon contact yet — walk-in must be created in Qomon first",
    );
    expect(result).toEqual({ pushed: 0, failed: 1 });
  });

  it("does not ask Qomon for the tag when there is nothing to push", async () => {
    const repository = fakeRepository();
    const client = {
      logInteraction: vi.fn().mockResolvedValue(undefined),
      findOrCreateTag: vi.fn().mockResolvedValue({ id: 77 }),
    };

    expect(await pushCheckInsToQomon(EVENT, repository, client)).toEqual({ pushed: 0, failed: 0 });
    expect(client.findOrCreateTag).not.toHaveBeenCalled();
  });
});
