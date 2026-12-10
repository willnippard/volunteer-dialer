import { describe, expect, it } from "vitest";
import { AdminServiceError } from "@/lib/admin-errors";
import type { StaffActor } from "@/lib/auth/actor";
import type { Campaign } from "@/phonebank/lib/campaigns/domain";
import type { CampaignRepository } from "@/phonebank/lib/campaigns/service";
import { CampaignServiceError } from "@/phonebank/lib/campaigns/service";
import { NO_PERMISSIONS } from "@/lib/organizations/domain";
import { mergeVolunteers } from "@/lib/volunteers/admin";
import { addToCampaignRoster, removeFromCampaignRoster } from "@/phonebank/lib/roster";
import { FakeVolunteerRepository } from "@/test/fake-volunteer-repository";

const ORG = "org-a";
const organizer: StaffActor = {
  staffId: "staff-1",
  name: "Pat",
  isSuperAdmin: false,
  mustChangePassword: false,
  orgId: ORG,
  role: "organizer",
  // Rosters and merges need no permission.
  permissions: NO_PERMISSIONS,
};

function campaignRepository(orgId = ORG): CampaignRepository {
  const campaign = { id: "camp-1", orgId, requireRoster: true } as Campaign;
  return { findById: async (id: string) => (id === "camp-1" ? campaign : null) } as unknown as CampaignRepository;
}

describe("rosters", () => {
  it("adds a picked volunteer, recording who added them", async () => {
    const volunteers = new FakeVolunteerRepository();
    const sam = volunteers.add(ORG, "Sam Lee", "sam lee");
    await addToCampaignRoster("camp-1", { volunteerId: sam.id }, organizer, { campaigns: campaignRepository(), volunteers });
    expect(volunteers.roster).toEqual([{ campaignId: "camp-1", volunteerId: sam.id, addedByStaffId: "staff-1" }]);
  });

  it("adds a typed name as the volunteer who already has it, not a duplicate", async () => {
    const volunteers = new FakeVolunteerRepository();
    const sam = volunteers.add(ORG, "Sam Lee", "sam lee");
    const added = await addToCampaignRoster("camp-1", { name: "  SAM  lee" }, organizer, {
      campaigns: campaignRepository(),
      volunteers,
    });
    expect(added.id).toBe(sam.id);
    expect(volunteers.volunteers).toHaveLength(1);
  });

  it("follows a merged spelling to the volunteer it points at", async () => {
    const volunteers = new FakeVolunteerRepository();
    const sam = volunteers.add(ORG, "Sam Lee", "sam lee");
    volunteers.add(ORG, "Sam L.", "sam l.", sam.id);
    const added = await addToCampaignRoster("camp-1", { name: "Sam L." }, organizer, {
      campaigns: campaignRepository(),
      volunteers,
    });
    expect(added.id).toBe(sam.id);
  });

  it("creates a volunteer for a name nobody has yet", async () => {
    const volunteers = new FakeVolunteerRepository();
    const added = await addToCampaignRoster("camp-1", { name: "Zoé Tremblay" }, organizer, {
      campaigns: campaignRepository(),
      volunteers,
    });
    expect(added).toMatchObject({ displayName: "Zoé Tremblay", nameKey: "zoe tremblay", orgId: ORG });
  });

  it("refuses a volunteer from another organization", async () => {
    const volunteers = new FakeVolunteerRepository();
    const outsider = volunteers.add("org-b", "Outsider", "outsider");
    await expect(
      addToCampaignRoster("camp-1", { volunteerId: outsider.id }, organizer, { campaigns: campaignRepository(), volunteers }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("treats another organization's campaign as not found", async () => {
    const volunteers = new FakeVolunteerRepository();
    await expect(
      addToCampaignRoster("camp-1", { name: "Sam" }, organizer, { campaigns: campaignRepository("org-b"), volunteers }),
    ).rejects.toBeInstanceOf(CampaignServiceError);
    await expect(
      removeFromCampaignRoster("camp-1", "v", organizer, { campaigns: campaignRepository("org-b"), volunteers }),
    ).rejects.toBeInstanceOf(CampaignServiceError);
  });

  it("removes a volunteer from the roster", async () => {
    const volunteers = new FakeVolunteerRepository();
    const sam = volunteers.add(ORG, "Sam Lee", "sam lee");
    await volunteers.addToRoster("camp-1", sam.id, null);
    await removeFromCampaignRoster("camp-1", sam.id, organizer, { campaigns: campaignRepository(), volunteers });
    expect(volunteers.roster).toEqual([]);
  });
});

describe("mergeVolunteers", () => {
  it("merges within the actor's organization", async () => {
    const volunteers = new FakeVolunteerRepository();
    await mergeVolunteers({ sourceId: "a", targetId: "b" }, organizer, volunteers);
    expect(volunteers.merges).toEqual([{ orgId: ORG, sourceId: "a", targetId: "b" }]);
  });

  it("turns the database's refusals into plain messages", async () => {
    for (const [code, expected] of [
      ["MERGE_SAME_VOLUNTEER", "INVALID"],
      ["MERGE_TARGET_INVALID", "NOT_FOUND"],
      ["MERGE_SOURCE_INVALID", "NOT_FOUND"],
    ] as const) {
      const volunteers = new FakeVolunteerRepository();
      volunteers.merge = async () => {
        throw { message: code };
      };
      const attempt = mergeVolunteers({ sourceId: "a", targetId: "b" }, organizer, volunteers);
      await expect(attempt).rejects.toBeInstanceOf(AdminServiceError);
      await expect(attempt).rejects.toMatchObject({ code: expected });
    }
  });
});
