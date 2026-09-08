import { describe, expect, it } from "vitest";
import { DEFAULT_FORM_CONFIG, type CampaignFormConfig } from "@/lib/campaigns/form-config";
import {
  claimNextContact,
  getContactStats,
  listSupportLevels,
  skipContact,
  submitInteraction,
  type ContactRepository,
  type SupportLevelOption,
} from "@/lib/contacts/service";
import type { Contact, ContactInteraction } from "@/lib/contacts/domain";

const contactId = "44444444-4444-4444-8444-444444444444";
const campaignId = "campaign-1";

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
  contacted: true,
  contactedAt: "2026-08-18T12:00:00.000Z",
  claimedBy: "Jamie Rivera",
  claimedAt: "2026-08-18T12:00:00.000Z",
};

class FakeContactRepository implements ContactRepository {
  claimResult: Contact | null = baseContact;
  claimCalls: Array<{ volunteerName: string; campaignId: string }> = [];
  supportLevels: SupportLevelOption[] = [{ label: "Strong supporter", qomonOptionId: 9 }];
  inserted: Array<Parameters<ContactRepository["insertInteraction"]>[0]> = [];
  released: Array<{ contactId: string; volunteerName: string }> = [];
  releaseError: Error | null = null;
  stats = { total: 0, contacted: 0 };
  contactCampaignId: string | null = campaignId;

  async claimNext(volunteerName: string, campaignId: string): Promise<Contact | null> {
    this.claimCalls.push({ volunteerName, campaignId });
    return this.claimResult;
  }

  async getCampaignId(): Promise<string | null> {
    return this.contactCampaignId;
  }

  async countByCampaign(): Promise<{ total: number; contacted: number }> {
    return this.stats;
  }

  async insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: string;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
    updateNeeded: boolean;
    updateNeededNotes: string | null;
    dataTeamNotes: string | null;
    customFieldAnswers: ContactInteraction["customFieldAnswers"];
  }): Promise<ContactInteraction> {
    this.inserted.push(input);
    return {
      id: "66666666-6666-4666-8666-666666666666",
      contactId: input.contactId,
      campaignId,
      callId: input.callId,
      volunteerName: input.volunteerName,
      outcome: input.outcome,
      notes: input.notes,
      supportLevel: input.supportLevel,
      updateNeeded: input.updateNeeded,
      updateNeededNotes: input.updateNeededNotes,
      dataTeamNotes: input.dataTeamNotes,
      customFieldAnswers: input.customFieldAnswers,
      createdAt: "2026-08-18T12:05:00.000Z",
    };
  }

  async listActiveSupportLevels(): Promise<SupportLevelOption[]> {
    return this.supportLevels;
  }

  async releaseContact(contactId: string, volunteerName: string): Promise<void> {
    if (this.releaseError) throw this.releaseError;
    this.released.push({ contactId, volunteerName });
  }
}

describe("claimNextContact", () => {
  it("returns the repository's claimed contact and passes the campaign id through", async () => {
    const repository = new FakeContactRepository();
    const result = await claimNextContact("Jamie Rivera", "campaign-1", repository);
    expect(result).toEqual(baseContact);
    expect(repository.claimCalls).toEqual([{ volunteerName: "Jamie Rivera", campaignId: "campaign-1" }]);
  });

  it("returns null when no contact is available", async () => {
    const repository = new FakeContactRepository();
    repository.claimResult = null;
    const result = await claimNextContact("Jamie Rivera", "campaign-1", repository);
    expect(result).toBeNull();
  });
});

describe("getContactStats", () => {
  it("returns the repository's counts", async () => {
    const repository = new FakeContactRepository();
    repository.stats = { total: 40, contacted: 12 };
    expect(await getContactStats("campaign-1", repository)).toEqual({ total: 40, contacted: 12 });
  });
});

describe("submitInteraction", () => {
  it("rejects a malformed contact id", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId: "not-a-uuid",
          campaignId,
          volunteerName: "Jamie Rivera",
          outcome: "reached",
          formConfig: DEFAULT_FORM_CONFIG,
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONTACT_ID" });
  });

  it("rejects a contact that belongs to a different campaign", async () => {
    const repository = new FakeContactRepository();
    repository.contactCampaignId = "campaign-2";

    await expect(
      submitInteraction(
        { contactId, campaignId, volunteerName: "Jamie Rivera", outcome: "reached", formConfig: DEFAULT_FORM_CONFIG },
        repository,
      ),
    ).rejects.toMatchObject({
      code: "INVALID_CONTACT_ID",
      message: "That contact could not be found.",
    });
    expect(repository.inserted).toEqual([]);
  });

  it("rejects a contact that does not exist", async () => {
    const repository = new FakeContactRepository();
    repository.contactCampaignId = null;

    await expect(
      submitInteraction(
        { contactId, campaignId, volunteerName: "Jamie Rivera", outcome: "reached", formConfig: DEFAULT_FORM_CONFIG },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONTACT_ID" });
    expect(repository.inserted).toEqual([]);
  });

  it("rejects an outcome that isn't one of the campaign's configured options", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId,
          campaignId,
          volunteerName: "Jamie Rivera",
          outcome: "not-a-real-outcome",
          formConfig: DEFAULT_FORM_CONFIG,
        },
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
          campaignId,
          volunteerName: "Jamie Rivera",
          outcome: "reached",
          formConfig: DEFAULT_FORM_CONFIG,
          supportLevel: "Not a real level",
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_SUPPORT_LEVEL" });
  });

  it("inserts a trimmed interaction with a valid support level", async () => {
    const repository = new FakeContactRepository();
    const result = await submitInteraction(
      {
        contactId,
        campaignId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        formConfig: DEFAULT_FORM_CONFIG,
        notes: "  Great chat  ",
        supportLevel: "Strong supporter",
        callId: "77777777-7777-4777-8777-777777777777",
      },
      repository,
    );

    expect(repository.inserted).toEqual([
      {
        contactId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        notes: "Great chat",
        supportLevel: "Strong supporter",
        callId: "77777777-7777-4777-8777-777777777777",
        updateNeeded: false,
        updateNeededNotes: null,
        dataTeamNotes: null,
        customFieldAnswers: [],
      },
    ]);
    expect(result.outcome).toBe("reached");
  });

  it("stores null notes and support level when omitted", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      { contactId, campaignId, volunteerName: "Jamie Rivera", outcome: "no_answer", formConfig: DEFAULT_FORM_CONFIG },
      repository,
    );

    expect(repository.inserted).toEqual([
      {
        contactId,
        volunteerName: "Jamie Rivera",
        outcome: "no_answer",
        notes: null,
        supportLevel: null,
        callId: null,
        updateNeeded: false,
        updateNeededNotes: null,
        dataTeamNotes: null,
        customFieldAnswers: [],
      },
    ]);
  });

  it("keeps the update-needed detail when the flag is set", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      {
        contactId,
        campaignId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        formConfig: DEFAULT_FORM_CONFIG,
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
        campaignId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        formConfig: DEFAULT_FORM_CONFIG,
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

  it("nulls the support level, update-needed detail, and notes when their form toggles are off, even if the client sent values", async () => {
    const repository = new FakeContactRepository();
    const formConfig: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      showSupportLevel: false,
      showUpdateNeeded: false,
      showNotes: false,
    };

    await submitInteraction(
      {
        contactId,
        campaignId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        formConfig,
        notes: "Great chat",
        supportLevel: "Strong supporter",
        updateNeeded: true,
        updateNeededNotes: "New phone number",
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      notes: null,
      supportLevel: null,
      updateNeeded: false,
      updateNeededNotes: null,
    });
  });

  it("rejects a custom answer for a field the campaign doesn't define", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        {
          contactId,
          campaignId,
          volunteerName: "Jamie Rivera",
          outcome: "reached",
          formConfig: DEFAULT_FORM_CONFIG,
          customAnswers: [{ fieldId: "nope", value: true }],
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CUSTOM_ANSWER" });
    expect(repository.inserted).toEqual([]);
  });

  it("stores a validated snapshot for each custom answer", async () => {
    const repository = new FakeContactRepository();
    const formConfig: CampaignFormConfig = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [{ id: "petition", type: "checkbox", label: "Signed petition?" }],
    };

    await submitInteraction(
      {
        contactId,
        campaignId,
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        formConfig,
        customAnswers: [{ fieldId: "petition", value: true }],
      },
      repository,
    );

    expect(repository.inserted[0]).toMatchObject({
      customFieldAnswers: [{ fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true }],
    });
  });
});

describe("skipContact", () => {
  it("releases the contact back to the pool", async () => {
    const repository = new FakeContactRepository();
    await skipContact(contactId, "Jamie Rivera", repository);

    expect(repository.released).toEqual([{ contactId, volunteerName: "Jamie Rivera" }]);
  });

  it("rejects a malformed contact id", async () => {
    const repository = new FakeContactRepository();
    await expect(skipContact("not-a-uuid", "Jamie Rivera", repository)).rejects.toMatchObject({
      code: "INVALID_CONTACT_ID",
    });
    expect(repository.released).toEqual([]);
  });

  it("propagates a repository error (e.g. not claimed by this volunteer)", async () => {
    const repository = new FakeContactRepository();
    repository.releaseError = new Error("not claimed by you");

    await expect(skipContact(contactId, "Jamie Rivera", repository)).rejects.toThrow(
      "not claimed by you",
    );
  });
});

describe("listSupportLevels", () => {
  it("returns the repository's active support levels", async () => {
    const repository = new FakeContactRepository();
    const result = await listSupportLevels(repository);
    expect(result).toEqual([{ label: "Strong supporter", qomonOptionId: 9 }]);
  });
});
