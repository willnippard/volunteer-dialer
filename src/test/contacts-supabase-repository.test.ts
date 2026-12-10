import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Contact } from "@/lib/contacts/domain";
import type { VolunteerRef } from "@/lib/contacts/service";

const volunteer: VolunteerRef = {
  orgId: "org-1",
  campaignId: "campaign-1",
  volunteerId: "volunteer-1",
  volunteerName: "Jamie Rivera",
};

const rpc = vi.fn();
const eq = vi.fn();
const select = vi.fn();
const update = vi.fn();
const from = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ rpc, from }),
}));

// SupabaseContactRepository must be imported after the mock above is registered so its
// module-level `createAdminSupabaseClient()` call picks up the mocked client.
const { SupabaseContactRepository, publicContact } = await import(
  "@/lib/contacts/supabase-repository"
);

beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue({ select, update });
  select.mockReturnValue({ eq });
});

const contactRow = {
  id: "44444444-4444-4444-8444-444444444444",
  qomon_id: 555,
  first_name: "Alex",
  last_name: "Chen",
  phone_e164: "+14165550198",
  total_donations: 120,
  member_status: "Member",
  preferred_language: "French",
  city: "Kitchener",
  riding: "Kitchener Centre",
  province: "ON",
  tags: ["Board Member"],
  contacted: true,
  contacted_at: "2026-08-18T12:00:00.000Z",
  claimed_by: "Jamie Rivera",
  claimed_at: "2026-08-18T12:00:00.000Z",
};

const allNullRow = {
  id: null,
  qomon_id: null,
  first_name: null,
  last_name: null,
  phone_e164: null,
  total_donations: null,
  member_status: null,
  preferred_language: null,
  city: null,
  riding: null,
  province: null,
  contacted: null,
  contacted_at: null,
  claimed_by: null,
  claimed_at: null,
};

describe("SupabaseContactRepository.claimNext", () => {
  it("maps a claimed contact row to a Contact", async () => {
    rpc.mockResolvedValue({ data: [contactRow], error: null });
    const repository = new SupabaseContactRepository();

    const result = await repository.claimNext(volunteer);

    expect(rpc).toHaveBeenCalledWith("claim_next_contact", {
      p_org_id: "org-1",
      p_campaign_id: "campaign-1",
      p_volunteer_id: "volunteer-1",
      p_volunteer_name: "Jamie Rivera",
    });
    expect(result).toEqual({
      id: contactRow.id,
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
      tags: ["Board Member"],
      contacted: true,
      contactedAt: "2026-08-18T12:00:00.000Z",
      claimedBy: "Jamie Rivera",
      claimedAt: "2026-08-18T12:00:00.000Z",
    });
  });

  it("returns null when the RPC reports no rows", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    const repository = new SupabaseContactRepository();

    expect(await repository.claimNext(volunteer)).toBeNull();
  });

  it("returns null when the RPC reports a bare null result", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const repository = new SupabaseContactRepository();

    expect(await repository.claimNext(volunteer)).toBeNull();
  });

  // Regression test for the review finding: claim_next_contact returns `public.contacts` (a
  // composite type). PostgREST executes composite-returning RPCs as `SELECT * FROM fn(...)`,
  // which for a NULL composite can materialize as one row of all-NULL columns rather than zero
  // rows. Without the `row && row.id` guard in claimNext, this row would be truthy and
  // toContact() would build a Contact with every field null instead of correctly signalling
  // "no contact available".
  it("returns null (not a null-field Contact) when PostgREST materializes the empty NULL composite as an all-null row", async () => {
    rpc.mockResolvedValue({ data: [allNullRow], error: null });
    const repository = new SupabaseContactRepository();

    expect(await repository.claimNext(volunteer)).toBeNull();
  });

  it("throws when the RPC returns an error", async () => {
    const rpcError = new Error("connection reset");
    rpc.mockResolvedValue({ data: null, error: rpcError });
    const repository = new SupabaseContactRepository();

    await expect(repository.claimNext(volunteer)).rejects.toBe(rpcError);
  });
});

describe("SupabaseContactRepository.countByCampaign", () => {
  it("returns the campaign's contact totals from the stats function", () => {
    rpc.mockResolvedValue({
      data: [{ total: 40, called: 12, claimed: 18 }],
      error: null,
    });

    const repository = new SupabaseContactRepository();

    return repository.countByCampaign("campaign-1").then((result) => {
      expect(rpc).toHaveBeenCalledWith("campaign_contact_stats", { p_campaign_id: "campaign-1" });
      expect(result).toEqual({ total: 40, called: 12, claimed: 18 });
    });
  });

  it("reports zeroes for a campaign the stats function returns no row for", async () => {
    rpc.mockResolvedValue({ data: [], error: null });

    const repository = new SupabaseContactRepository();

    expect(await repository.countByCampaign("campaign-1")).toEqual({
      total: 0,
      called: 0,
      claimed: 0,
    });
  });

  it("propagates a stats function error", async () => {
    const rpcError = new Error("rpc failed");
    rpc.mockResolvedValue({ data: null, error: rpcError });

    const repository = new SupabaseContactRepository();

    await expect(repository.countByCampaign("campaign-1")).rejects.toBe(rpcError);
  });
});

describe("SupabaseContactRepository.getCampaignId", () => {
  it("returns the contact's campaign id", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: { campaign_id: "campaign-1" },
      error: null,
    });
    eq.mockReturnValue({ maybeSingle });

    const repository = new SupabaseContactRepository();
    const result = await repository.getCampaignId("44444444-4444-4444-8444-444444444444");

    expect(from).toHaveBeenCalledWith("contacts");
    expect(select).toHaveBeenCalledWith("campaign_id");
    expect(eq).toHaveBeenCalledWith("id", "44444444-4444-4444-8444-444444444444");
    expect(result).toBe("campaign-1");
  });

  it("returns null when no contact matches the id", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    eq.mockReturnValue({ maybeSingle });

    const repository = new SupabaseContactRepository();

    expect(await repository.getCampaignId("44444444-4444-4444-8444-444444444444")).toBeNull();
  });

  it("throws when the query fails", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: new Error("boom") });
    eq.mockReturnValue({ maybeSingle });

    const repository = new SupabaseContactRepository();

    await expect(
      repository.getCampaignId("44444444-4444-4444-8444-444444444444"),
    ).rejects.toThrow("boom");
  });
});

describe("SupabaseContactRepository.getVoicemailMatchContext", () => {
  it("reads only the matchable fields and the campaign for voicemail selection", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        campaign_id: "campaign-1",
        member_status: "Current (Voting)",
        preferred_language: "en_US",
        tags: ["green party member"],
      },
      error: null,
    });
    eq.mockReturnValue({ maybeSingle });

    const repository = new SupabaseContactRepository();
    const context = await repository.getVoicemailMatchContext("contact-1");

    expect(from).toHaveBeenCalledWith("contacts");
    expect(select).toHaveBeenCalledWith(
      "campaign_id, member_status, preferred_language, tags",
    );
    expect(eq).toHaveBeenCalledWith("id", "contact-1");
    expect(context).toEqual({
      campaignId: "campaign-1",
      memberStatus: "Current (Voting)",
      preferredLanguage: "en_US",
      tags: ["green party member"],
    });
  });

  it("returns null when the contact does not exist", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null });
    eq.mockReturnValue({ maybeSingle });

    const repository = new SupabaseContactRepository();

    expect(await repository.getVoicemailMatchContext("missing")).toBeNull();
  });

  it("maps a null tags value to an empty array", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        campaign_id: "campaign-1",
        member_status: "Member",
        preferred_language: "en_US",
        tags: null,
      },
      error: null,
    });
    eq.mockReturnValue({ maybeSingle });

    const repository = new SupabaseContactRepository();
    const context = await repository.getVoicemailMatchContext("contact-1");

    expect(context?.tags).toEqual([]);
  });

  it("throws when the query fails", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: new Error("boom") });
    eq.mockReturnValue({ maybeSingle });

    const repository = new SupabaseContactRepository();

    await expect(
      repository.getVoicemailMatchContext("contact-1"),
    ).rejects.toThrow("boom");
  });
});

describe("publicContact", () => {
  // publicContact() enforces this feature's core privacy guarantee — the
  // phone number and Qomon ID must never reach the browser. Build a
  // realistic full Contact (including phoneE164 and qomonId) and assert the
  // exact key allowlist, matching the exhaustive-key-list pattern already
  // used for `connectInput` in dialer.test.tsx, so a future refactor that
  // spreads the full object instead of allowlisting fields fails this test.
  const fullContact: Contact = {
    id: "44444444-4444-4444-8444-444444444444",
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
    tags: ["Board Member"],
    contacted: true,
    contactedAt: "2026-08-18T12:00:00.000Z",
    claimedBy: "Jamie Rivera",
    claimedAt: "2026-08-18T12:00:00.000Z",
  };

  it("exposes only the browser-safe allowlist of fields", () => {
    const result = publicContact(fullContact);

    expect(Object.keys(result).sort()).toEqual([
      "city",
      "firstName",
      "id",
      "lastName",
      "memberStatus",
      "preferredLanguage",
      "province",
      "riding",
      "tags",
      "timezone",
    ]);
    expect(result).toEqual({
      id: fullContact.id,
      firstName: fullContact.firstName,
      lastName: fullContact.lastName,
      memberStatus: fullContact.memberStatus,
      preferredLanguage: fullContact.preferredLanguage,
      city: fullContact.city,
      riding: fullContact.riding,
      province: fullContact.province,
      timezone: "America/Toronto",
      tags: fullContact.tags,
    });
  });

  // The city lookup table lives on the server, so publicContact() is where a
  // contact's zone is decided. These assert the derivation happens here rather
  // than the browser being handed a raw province to resolve for itself.
  it("derives a timezone from the contact's city and province", () => {
    expect(publicContact({ ...fullContact, city: "Kenora" }).timezone).toBe("America/Winnipeg");
    expect(publicContact({ ...fullContact, city: "Thunder Bay" }).timezone).toBe("America/Toronto");
  });

  it("derives a null timezone when the province is unknown", () => {
    expect(publicContact({ ...fullContact, province: null }).timezone).toBeNull();
  });

  it("never leaks the phone number or Qomon ID", () => {
    const result = publicContact(fullContact) as Record<string, unknown>;

    expect(result).not.toHaveProperty("phoneE164");
    expect(result).not.toHaveProperty("qomonId");
    expect(JSON.stringify(result)).not.toContain(fullContact.phoneE164);
  });
});

describe("SupabaseContactRepository.releaseContact", () => {
  // Builds the PostgREST chain releaseContact walks, recording the filters it
  // applied so the guard itself can be asserted -- the guard is the whole
  // point of the method, and it is expressed entirely as query filters.
  function mockRelease(rows: Array<{ id: string }> | null, error: Error | null = null) {
    const filters: Array<[string, ...unknown[]]> = [];
    const selectId = vi.fn().mockResolvedValue({ data: rows, error });
    const builder: Record<string, unknown> = { select: selectId };
    builder.eq = vi.fn((column: string, value: unknown) => {
      filters.push(["eq", column, value]);
      return builder;
    });
    builder.not = vi.fn((column: string, operator: string, value: unknown) => {
      filters.push(["not", column, operator, value]);
      return builder;
    });
    update.mockReturnValue(builder);
    return { filters, selectId };
  }

  it("clears the claim on the contact the volunteer currently holds", async () => {
    const { filters } = mockRelease([{ id: "44444444-4444-4444-8444-444444444444" }]);

    const repository = new SupabaseContactRepository();
    await repository.releaseContact("44444444-4444-4444-8444-444444444444", volunteer);

    expect(from).toHaveBeenCalledWith("contacts");
    expect(update).toHaveBeenCalledWith({
      contacted: false,
      contacted_at: null,
      claimed_by: null,
      claimed_by_volunteer_id: null,
      claimed_at: null,
    });
    expect(filters).toContainEqual(["eq", "id", "44444444-4444-4444-8444-444444444444"]);
  });

  // The claimer is the volunteers row, not the typed name, so two volunteers
  // sharing a name can't skip each other's contacts, and the campaign filter
  // keeps another campaign's contact out of reach even with a guessed id.
  it("only releases the volunteer's own claim in their own campaign", async () => {
    const { filters } = mockRelease([{ id: "44444444-4444-4444-8444-444444444444" }]);

    const repository = new SupabaseContactRepository();
    await repository.releaseContact("44444444-4444-4444-8444-444444444444", volunteer);

    expect(filters).toContainEqual(["eq", "campaign_id", "campaign-1"]);
    expect(filters).toContainEqual(["eq", "claimed_by_volunteer_id", "volunteer-1"]);
    expect(filters).not.toContainEqual(["eq", "claimed_by", "Jamie Rivera"]);
  });

  // The guard used to be `.eq("contacted", true)`. A demo campaign's claim
  // deliberately leaves contacted false (see the is_demo branch of
  // claim_next_contact), so that filter matched nothing and Skip failed with
  // "isn't currently claimed by you" in the one campaign built to demonstrate
  // it. claimed_at is the field that actually means "held right now", and it
  // is set by both branches.
  it("guards on the claim timestamp, not on contacted, so skipping works in a demo campaign", async () => {
    const { filters } = mockRelease([{ id: "44444444-4444-4444-8444-444444444444" }]);

    const repository = new SupabaseContactRepository();
    await repository.releaseContact("44444444-4444-4444-8444-444444444444", volunteer);

    expect(filters).toContainEqual(["not", "claimed_at", "is", null]);
    expect(filters).not.toContainEqual(["eq", "contacted", true]);
  });

  it("refuses to release a contact the volunteer does not hold", async () => {
    mockRelease([]);

    const repository = new SupabaseContactRepository();

    await expect(
      repository.releaseContact("44444444-4444-4444-8444-444444444444", volunteer),
    ).rejects.toThrow("isn't currently claimed by you");
  });

  it("throws when the update fails", async () => {
    const updateError = new Error("connection reset");
    mockRelease(null, updateError);

    const repository = new SupabaseContactRepository();

    await expect(
      repository.releaseContact("44444444-4444-4444-8444-444444444444", volunteer),
    ).rejects.toBe(updateError);
  });
});

describe("SupabaseContactRepository.listActiveSupportLevels", () => {
  it("reads only the active support levels of the given organization", async () => {
    const filters: Array<[string, unknown]> = [];
    const order = vi.fn().mockResolvedValue({
      data: [{ label: "Strong supporter", qomon_option_id: 9 }],
      error: null,
    });
    const builder: Record<string, unknown> = { order };
    builder.eq = vi.fn((column: string, value: unknown) => {
      filters.push([column, value]);
      return builder;
    });
    select.mockReturnValue(builder);

    const repository = new SupabaseContactRepository();
    const result = await repository.listActiveSupportLevels("org-1");

    expect(from).toHaveBeenCalledWith("qomon_support_levels");
    expect(filters).toContainEqual(["org_id", "org-1"]);
    expect(filters).toContainEqual(["is_active", true]);
    expect(result).toEqual([{ label: "Strong supporter", qomonOptionId: 9 }]);
  });
});

describe("SupabaseContactRepository.insertInteraction", () => {
  it("records which volunteer logged the interaction", async () => {
    const insert = vi.fn();
    const single = vi.fn().mockResolvedValue({
      data: {
        id: "66666666-6666-4666-8666-666666666666",
        contact_id: "44444444-4444-4444-8444-444444444444",
        call_id: null,
        volunteer_name: "Jamie Rivera",
        outcome: "reached",
        notes: null,
        support_level: null,
        update_needed: false,
        update_needed_notes: null,
        callback_requested: false,
        callback_days: [],
        callback_times: [],
        data_team_notes: null,
        created_at: "2026-08-18T12:05:00.000Z",
      },
      error: null,
    });
    insert.mockReturnValue({ select: vi.fn().mockReturnValue({ single }) });
    from.mockReturnValue({ insert });

    const repository = new SupabaseContactRepository();
    await repository.insertInteraction({
      contactId: "44444444-4444-4444-8444-444444444444",
      volunteerId: "volunteer-1",
      volunteerName: "Jamie Rivera",
      outcome: "reached",
      notes: null,
      supportLevel: null,
      callId: null,
      updateNeeded: false,
      updateNeededNotes: null,
      callbackRequested: false,
      callbackDays: [],
      callbackTimes: [],
      dataTeamNotes: null,
    });

    expect(from).toHaveBeenCalledWith("contact_interactions");
    expect(insert).toHaveBeenCalledWith(
      expect.objectContaining({ volunteer_id: "volunteer-1", volunteer_name: "Jamie Rivera" }),
    );
  });
});
