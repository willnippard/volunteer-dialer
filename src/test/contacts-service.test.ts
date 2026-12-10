import { describe, expect, it } from "vitest";
import {
  claimNextContact,
  countRemainingContacts,
  getContactStats,
  listSupportLevels,
  skipContact,
  submitInteraction,
  type ContactRepository,
  type SupportLevelOption,
  type VolunteerRef,
} from "@/lib/contacts/service";
import type { Contact, ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";

const contactId = "44444444-4444-4444-8444-444444444444";
const campaignId = "campaign-1";
const orgId = "org-1";

const volunteer: VolunteerRef = {
  orgId,
  campaignId,
  volunteerId: "volunteer-1",
  volunteerName: "Jamie Rivera",
};

const baseContact: Contact = {
  id: contactId,
  qomonId: 555,
  firstName: "Alex",
  lastName: "Chen",
  phoneE164: "+14165550198",
  totalDonations: 120,
  memberStatus: "Member",
  preferredLanguage: "French",
  city: "Kitchener",
  riding: "Kitchener Centre",
  province: "ON",
  tags: [],
};

class FakeContactRepository implements ContactRepository {
  claimResult: Contact | null = baseContact;
  claimCalls: VolunteerRef[] = [];
  supportLevelOrgIds: string[] = [];
  supportLevels: SupportLevelOption[] = [{ label: "Strong supporter", qomonOptionId: 9 }];
  inserted: Array<Parameters<ContactRepository["insertInteraction"]>[0]> = [];
  released: Array<{ contactId: string; volunteer: VolunteerRef }> = [];
  releaseError: Error | null = null;
  stats = { total: 0, called: 0, claimed: 0 };
  // The campaigns the fake's contact is on. Tests that exercise the
  // cross-campaign guard override this; everything else leaves it including
  // the campaign id the submitInteraction inputs below use.
  contactCampaignIds: string[] = [campaignId];

  async claimNext(volunteer: VolunteerRef): Promise<Contact | null> {
    this.claimCalls.push(volunteer);
    return this.claimResult;
  }

  async getVoicemailMatchContext(): Promise<null> {
    return null;
  }

  async isInCampaign(_contactId: string, campaignId: string): Promise<boolean> {
    return this.contactCampaignIds.includes(campaignId);
  }

  callbacksEnabled = true;

  async campaignCallbacksEnabled(): Promise<boolean> {
    return this.callbacksEnabled;
  }

  async countByCampaign(): Promise<{ total: number; called: number; claimed: number }> {
    return this.stats;
  }

  async insertInteraction(input: {
    contactId: string;
    campaignId: string;
    volunteerId: string;
    volunteerName: string;
    outcome: ContactOutcome;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
    updateNeeded: boolean;
    updateNeededNotes: string | null;
    callbackRequested: boolean;
    callbackDays: string[];
    callbackTimes: string[];
    dataTeamNotes: string | null;
  }): Promise<ContactInteraction> {
    this.inserted.push(input);
    return {
      id: "66666666-6666-4666-8666-666666666666",
      contactId: input.contactId,
      campaignId: input.campaignId,
      callId: input.callId,
      volunteerName: input.volunteerName,
      outcome: input.outcome,
      notes: input.notes,
      supportLevel: input.supportLevel,
      updateNeeded: input.updateNeeded,
      updateNeededNotes: input.updateNeededNotes,
      callbackRequested: input.callbackRequested,
      callbackDays: input.callbackDays as ContactInteraction["callbackDays"],
      callbackTimes: input.callbackTimes as ContactInteraction["callbackTimes"],
      dataTeamNotes: input.dataTeamNotes,
      createdAt: "2026-08-18T12:05:00.000Z",
    };
  }

  async listActiveSupportLevels(orgId: string): Promise<SupportLevelOption[]> {
    this.supportLevelOrgIds.push(orgId);
    return this.supportLevels;
  }

  async releaseContact(contactId: string, volunteer: VolunteerRef): Promise<void> {
    if (this.releaseError) throw this.releaseError;
    this.released.push({ contactId, volunteer });
  }
}

describe("claimNextContact", () => {
  it("returns the repository's claimed contact and passes the volunteer through", async () => {
    const repository = new FakeContactRepository();
    const result = await claimNextContact(volunteer, repository);
    expect(result).toEqual(baseContact);
    expect(repository.claimCalls).toEqual([volunteer]);
  });

  it("returns null when no contact is available", async () => {
    const repository = new FakeContactRepository();
    repository.claimResult = null;
    const result = await claimNextContact(volunteer, repository);
    expect(result).toBeNull();
  });
});

describe("getContactStats", () => {
  it("returns the repository's counts", async () => {
    const repository = new FakeContactRepository();
    repository.stats = { total: 40, called: 12, claimed: 18 };
    expect(await getContactStats("campaign-1", repository)).toEqual({
      total: 40,
      called: 12,
      claimed: 18,
    });
  });
});

describe("countRemainingContacts", () => {
  it("counts every contact not yet handed out", async () => {
    const repository = new FakeContactRepository();
    repository.stats = { total: 40, called: 12, claimed: 18 };
    expect(await countRemainingContacts("campaign-1", repository)).toEqual({ total: 40, remaining: 22 });
  });

  it("never reports a negative count", async () => {
    const repository = new FakeContactRepository();
    repository.stats = { total: 3, called: 3, claimed: 5 };
    expect(await countRemainingContacts("campaign-1", repository)).toEqual({ total: 3, remaining: 0 });
  });
});

describe("submitInteraction", () => {
  it("rejects a malformed contact id", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        { contactId: "not-a-uuid", volunteer, outcome: "reached" },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONTACT_ID" });
  });

  it("rejects a contact that is only on another campaign", async () => {
    const repository = new FakeContactRepository();
    repository.contactCampaignIds = ["campaign-2"];

    await expect(
      submitInteraction(
        { contactId, volunteer, outcome: "reached" },
        repository,
      ),
    ).rejects.toMatchObject({
      code: "INVALID_CONTACT_ID",
      // Deliberately the same message as a contact that doesn't exist, so a
      // cross-campaign probe can't tell the two apart.
      message: "That contact could not be found.",
    });
    expect(repository.inserted).toEqual([]);
  });

  it("records the volunteer's own campaign for a contact on several", async () => {
    const repository = new FakeContactRepository();
    repository.contactCampaignIds = ["campaign-2", campaignId];

    await submitInteraction({ contactId, volunteer, outcome: "reached" }, repository);

    expect(repository.inserted).toEqual([expect.objectContaining({ contactId, campaignId })]);
  });

  it("rejects a contact that does not exist", async () => {
    const repository = new FakeContactRepository();
    repository.contactCampaignIds = [];

    await expect(
      submitInteraction(
        { contactId, volunteer, outcome: "reached" },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONTACT_ID" });
    expect(repository.inserted).toEqual([]);
  });

  it("rejects an invalid outcome", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        { contactId, volunteer, outcome: "not-a-real-outcome" },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_OUTCOME" });
  });

  it("rejects a support level that is not currently active", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId,
          volunteer,
          outcome: "reached",
          supportLevel: "Not a real level",
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_SUPPORT_LEVEL" });
  });

  it("validates the support level against the volunteer's organization", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      { contactId, volunteer, outcome: "reached", supportLevel: "Strong supporter" },
      repository,
    );

    expect(repository.supportLevelOrgIds).toEqual([orgId]);
  });

  it("inserts a trimmed interaction with a valid support level", async () => {
    const repository = new FakeContactRepository();
    const result = await submitInteraction(
      {
        contactId,
        volunteer,
        outcome: "reached",
        notes: "  Great chat  ",
        supportLevel: "Strong supporter",
        callId: "77777777-7777-4777-8777-777777777777",
      },
      repository,
    );

    expect(repository.inserted).toEqual([
      {
        contactId,
        campaignId,
        volunteerId: "volunteer-1",
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        notes: "Great chat",
        supportLevel: "Strong supporter",
        callId: "77777777-7777-4777-8777-777777777777",
        updateNeeded: false,
        updateNeededNotes: null,
        callbackRequested: false,
        callbackDays: [],
        callbackTimes: [],
        dataTeamNotes: null,
      },
    ]);
    expect(result.outcome).toBe("reached");
  });

  it("stores null notes and support level when omitted", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      { contactId, volunteer, outcome: "no_answer" },
      repository,
    );

    expect(repository.inserted).toEqual([
      {
        contactId,
        campaignId,
        volunteerId: "volunteer-1",
        volunteerName: "Jamie Rivera",
        outcome: "no_answer",
        notes: null,
        supportLevel: null,
        callId: null,
        updateNeeded: false,
        updateNeededNotes: null,
        callbackRequested: false,
        callbackDays: [],
        callbackTimes: [],
        dataTeamNotes: null,
      },
    ]);
  });

  it("keeps the update-needed detail when the flag is set", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      {
        contactId,
        volunteer,
        outcome: "reached",
        updateNeeded: true,
        updateNeededNotes: "  Wrong phone number, they gave a new one  ",
        dataTeamNotes: "  Duplicate of another record  ",
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      updateNeeded: true,
      updateNeededNotes: "Wrong phone number, they gave a new one",
      dataTeamNotes: "Duplicate of another record",
    });
  });

  it("drops the update-needed detail when the flag is not set, even if notes were sent", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      {
        contactId,
        volunteer,
        outcome: "reached",
        updateNeeded: false,
        updateNeededNotes: "Leftover text from an unchecked box",
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      updateNeeded: false,
      updateNeededNotes: null,
    });
  });

  it("keeps the requested callback days and times when the flag is set", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      {
        contactId,
        volunteer,
        outcome: "reached",
        callbackRequested: true,
        callbackDays: ["monday", "wednesday"],
        callbackTimes: ["morning"],
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      callbackRequested: true,
      callbackDays: ["monday", "wednesday"],
      callbackTimes: ["morning"],
    });
  });

  // The form hides the callback fields when the campaign has them switched
  // off, but that is a client-side decision. A stale tab left open across the
  // setting change, or a hand-rolled request, must not be able to write a
  // callback into a campaign whose admins turned the section off -- it would
  // be invisible in the UI yet still reach Qomon as a "callback requested"
  // tag.
  it("discards a callback for a campaign that does not collect them", async () => {
    const repository = new FakeContactRepository();
    repository.callbacksEnabled = false;

    await submitInteraction(
      {
        contactId,
        volunteer,
        outcome: "reached",
        callbackRequested: true,
        callbackDays: ["monday"],
        callbackTimes: ["morning"],
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      callbackRequested: false,
      callbackDays: [],
      callbackTimes: [],
    });
  });

  it("stores empty days/times as 'any time' when the callback flag is set with none picked", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      {
        contactId,
        volunteer,
        outcome: "reached",
        callbackRequested: true,
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      callbackRequested: true,
      callbackDays: [],
      callbackTimes: [],
    });
  });

  it("drops any submitted days/times when the callback flag is not set", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      {
        contactId,
        volunteer,
        outcome: "reached",
        callbackRequested: false,
        callbackDays: ["monday"],
        callbackTimes: ["morning"],
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      callbackRequested: false,
      callbackDays: [],
      callbackTimes: [],
    });
  });

  it("rejects an unrecognized callback day", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId,
          volunteer,
          outcome: "reached",
          callbackRequested: true,
          callbackDays: ["someday"],
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CALLBACK_WINDOW" });
    expect(repository.inserted).toEqual([]);
  });

  it("rejects an unrecognized callback time of day", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId,
          volunteer,
          outcome: "reached",
          callbackRequested: true,
          callbackTimes: ["midnight"],
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CALLBACK_WINDOW" });
    expect(repository.inserted).toEqual([]);
  });
});

describe("skipContact", () => {
  it("releases the contact back to the pool as the volunteer's own claim", async () => {
    const repository = new FakeContactRepository();
    await skipContact(contactId, volunteer, repository);

    // The whole volunteer goes through, so the repository can scope the
    // release to this volunteer's claim in this campaign.
    expect(repository.released).toEqual([{ contactId, volunteer }]);
  });

  it("rejects a malformed contact id", async () => {
    const repository = new FakeContactRepository();
    await expect(skipContact("not-a-uuid", volunteer, repository)).rejects.toMatchObject({
      code: "INVALID_CONTACT_ID",
    });
    expect(repository.released).toEqual([]);
  });

  it("propagates a repository error (e.g. not claimed by this volunteer)", async () => {
    const repository = new FakeContactRepository();
    repository.releaseError = new Error("not claimed by you");

    await expect(skipContact(contactId, volunteer, repository)).rejects.toThrow(
      "not claimed by you",
    );
  });
});

describe("listSupportLevels", () => {
  it("returns the repository's active support levels", async () => {
    const repository = new FakeContactRepository();
    const result = await listSupportLevels(orgId, repository);
    expect(result).toEqual([{ label: "Strong supporter", qomonOptionId: 9 }]);
    expect(repository.supportLevelOrgIds).toEqual([orgId]);
  });
});
