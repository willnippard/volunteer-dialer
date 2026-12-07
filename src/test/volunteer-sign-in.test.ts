import { describe, expect, it } from "vitest";
import { resolveVolunteerSignIn, VolunteerServiceError } from "@/lib/volunteers/service";
import { FakeVolunteerRepository } from "@/test/fake-volunteer-repository";

const ORG = "org-a";
const OTHER_ORG = "org-b";
const open = { id: "camp-open", orgId: ORG, requireRoster: false };
const rostered = { id: "camp-roster", orgId: ORG, requireRoster: true };

function setup() {
  const repository = new FakeVolunteerRepository();
  const samantha = repository.add(ORG, "Samantha Lee", "samantha lee");
  const jordan = repository.add(ORG, "Jordan Park", "jordan park");
  const otherOrgSam = repository.add(OTHER_ORG, "Samantha Lee", "samantha lee");
  return { repository, samantha, jordan, otherOrgSam };
}

describe("resolveVolunteerSignIn", () => {
  describe("open campaigns", () => {
    it("signs in an exact match however it was typed", async () => {
      const { repository, samantha } = setup();
      const result = await resolveVolunteerSignIn({ campaign: open, typedName: "  SAMANTHA   lee " }, repository);
      expect(result).toEqual({ status: "signed-in", volunteer: samantha });
      expect(repository.touched).toEqual([samantha.id]);
    });

    it("puts whoever signs in on the roster", async () => {
      const { repository, samantha } = setup();
      await resolveVolunteerSignIn({ campaign: open, typedName: "Samantha Lee" }, repository);
      expect(await repository.isOnRoster(open.id, samantha.id)).toBe(true);
      expect(repository.roster[0].addedByStaffId).toBeNull();
    });

    it("resolves an old spelling that was merged into another volunteer", async () => {
      const { repository, samantha } = setup();
      repository.add(ORG, "Sam L.", "sam l.", samantha.id);
      const result = await resolveVolunteerSignIn({ campaign: open, typedName: "sam l." }, repository);
      expect(result).toMatchObject({ status: "signed-in", volunteer: { id: samantha.id } });
    });

    it("offers close names instead of quietly creating a near-duplicate", async () => {
      const { repository, samantha, otherOrgSam } = setup();
      const result = await resolveVolunteerSignIn({ campaign: open, typedName: "Samantha" }, repository);
      expect(result.status).toBe("choose-name");
      if (result.status !== "choose-name") return;
      expect(result.allowNew).toBe(true);
      expect(result.roster).toBeNull();
      const ids = result.suggestions.map((s) => s.volunteerId);
      expect(ids).toContain(samantha.id);
      // Suggestions never reach into another organization.
      expect(ids).not.toContain(otherOrgSam.id);
      expect(repository.volunteers).toHaveLength(3);
    });

    it("signs in the volunteer picked from the suggestions", async () => {
      const { repository, samantha } = setup();
      const result = await resolveVolunteerSignIn(
        { campaign: open, typedName: "Samantha", chosenVolunteerId: samantha.id },
        repository,
      );
      expect(result).toMatchObject({ status: "signed-in", volunteer: { id: samantha.id } });
    });

    it("refuses a picked id from another organization", async () => {
      const { repository, otherOrgSam } = setup();
      await expect(
        resolveVolunteerSignIn({ campaign: open, typedName: "Samantha", chosenVolunteerId: otherOrgSam.id }, repository),
      ).rejects.toMatchObject({ code: "VOLUNTEER_NOT_FOUND" });
    });

    it("creates a new volunteer, trimmed, when they say they're new", async () => {
      const { repository } = setup();
      const result = await resolveVolunteerSignIn(
        { campaign: open, typedName: "  Zoé   Tremblay ", createNew: true },
        repository,
      );
      expect(result).toMatchObject({
        status: "signed-in",
        volunteer: { displayName: "Zoé Tremblay", nameKey: "zoe tremblay", orgId: ORG },
      });
    });

    it("treats 'I'm new' for a name that already exists as that volunteer", async () => {
      const { repository, samantha } = setup();
      const result = await resolveVolunteerSignIn(
        { campaign: open, typedName: "samantha lee", createNew: true },
        repository,
      );
      expect(result).toMatchObject({ status: "signed-in", volunteer: { id: samantha.id } });
      expect(repository.volunteers).toHaveLength(3);
    });

    it("rejects a blank name", async () => {
      const { repository } = setup();
      await expect(resolveVolunteerSignIn({ campaign: open, typedName: "   " }, repository)).rejects.toBeInstanceOf(
        VolunteerServiceError,
      );
    });
  });

  describe("roster campaigns", () => {
    it("signs in a volunteer on the roster", async () => {
      const { repository, samantha } = setup();
      await repository.addToRoster(rostered.id, samantha.id, "staff-1");
      const result = await resolveVolunteerSignIn({ campaign: rostered, typedName: "Samantha Lee" }, repository);
      expect(result).toMatchObject({ status: "signed-in", volunteer: { id: samantha.id } });
    });

    it("doesn't let a known volunteer in if they aren't on the roster", async () => {
      const { repository, samantha, jordan } = setup();
      await repository.addToRoster(rostered.id, jordan.id, "staff-1");
      const result = await resolveVolunteerSignIn({ campaign: rostered, typedName: "Samantha Lee" }, repository);
      expect(result.status).toBe("choose-name");
      if (result.status !== "choose-name") return;
      expect(result.allowNew).toBe(false);
      expect(result.roster?.map((entry) => entry.volunteerId)).toEqual([jordan.id]);
      expect(result.suggestions.map((s) => s.volunteerId)).not.toContain(samantha.id);
    });

    it("refuses to create a new name", async () => {
      const { repository } = setup();
      await expect(
        resolveVolunteerSignIn({ campaign: rostered, typedName: "New Person", createNew: true }, repository),
      ).rejects.toMatchObject({ code: "NOT_ON_ROSTER" });
    });

    it("refuses a picked volunteer who isn't on the roster", async () => {
      const { repository, samantha } = setup();
      await expect(
        resolveVolunteerSignIn(
          { campaign: rostered, typedName: "x", chosenVolunteerId: samantha.id },
          repository,
        ),
      ).rejects.toMatchObject({ code: "VOLUNTEER_NOT_FOUND" });
    });

    it("never adds anyone to the roster by signing in", async () => {
      const { repository, samantha } = setup();
      await repository.addToRoster(rostered.id, samantha.id, "staff-1");
      await resolveVolunteerSignIn({ campaign: rostered, typedName: "Samantha Lee" }, repository);
      expect(repository.roster).toHaveLength(1);
    });
  });
});
