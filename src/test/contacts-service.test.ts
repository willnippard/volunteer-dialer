import { describe, expect, it } from "vitest";
import {
  claimNextContact,
  ContactServiceError,
  listSupportLevels,
  submitInteraction,
  type ContactRepository,
  type SupportLevelOption,
} from "@/lib/contacts/service";
import type { Contact, ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";

const contactId = "44444444-4444-4444-8444-444444444444";

const baseContact: Contact = {
  id: contactId,
  qomonId: 555,
  firstName: "Alex",
  lastName: "Chen",
  phoneE164: "+14165550198",
  totalDonations: 120,
  memberStatus: "Member",
  contacted: true,
  contactedAt: "2026-08-18T12:00:00.000Z",
  claimedBy: "Jamie Rivera",
  claimedAt: "2026-08-18T12:00:00.000Z",
};

class FakeContactRepository implements ContactRepository {
  claimResult: Contact | null = baseContact;
  supportLevels: SupportLevelOption[] = [{ label: "Strong supporter", qomonOptionId: 9 }];
  inserted: Array<Parameters<ContactRepository["insertInteraction"]>[0]> = [];

  async claimNext(): Promise<Contact | null> {
    return this.claimResult;
  }

  async insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: ContactOutcome;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
  }): Promise<ContactInteraction> {
    this.inserted.push(input);
    return {
      id: "66666666-6666-4666-8666-666666666666",
      contactId: input.contactId,
      callId: input.callId,
      volunteerName: input.volunteerName,
      outcome: input.outcome,
      notes: input.notes,
      supportLevel: input.supportLevel,
      createdAt: "2026-08-18T12:05:00.000Z",
    };
  }

  async listActiveSupportLevels(): Promise<SupportLevelOption[]> {
    return this.supportLevels;
  }
}

describe("claimNextContact", () => {
  it("returns the repository's claimed contact", async () => {
    const repository = new FakeContactRepository();
    const result = await claimNextContact("Jamie Rivera", repository);
    expect(result).toEqual(baseContact);
  });

  it("returns null when no contact is available", async () => {
    const repository = new FakeContactRepository();
    repository.claimResult = null;
    const result = await claimNextContact("Jamie Rivera", repository);
    expect(result).toBeNull();
  });
});

describe("submitInteraction", () => {
  it("rejects a malformed contact id", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        { contactId: "not-a-uuid", volunteerName: "Jamie Rivera", outcome: "reached" },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONTACT_ID" });
  });

  it("rejects an invalid outcome", async () => {
    const repository = new FakeContactRepository();
    await expect(
      submitInteraction(
        { contactId, volunteerName: "Jamie Rivera", outcome: "not-a-real-outcome" },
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
          volunteerName: "Jamie Rivera",
          outcome: "reached",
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
        volunteerName: "Jamie Rivera",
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
        volunteerName: "Jamie Rivera",
        outcome: "reached",
        notes: "Great chat",
        supportLevel: "Strong supporter",
        callId: "77777777-7777-4777-8777-777777777777",
      },
    ]);
    expect(result.outcome).toBe("reached");
  });

  it("stores null notes and support level when omitted", async () => {
    const repository = new FakeContactRepository();
    await submitInteraction(
      { contactId, volunteerName: "Jamie Rivera", outcome: "no_answer" },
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
      },
    ]);
  });
});

describe("listSupportLevels", () => {
  it("returns the repository's active support levels", async () => {
    const repository = new FakeContactRepository();
    const result = await listSupportLevels(repository);
    expect(result).toEqual([{ label: "Strong supporter", qomonOptionId: 9 }]);
  });
});
