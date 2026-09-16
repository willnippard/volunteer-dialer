import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Contact } from "@/lib/contacts/domain";

const rpc = vi.fn();
const eq = vi.fn();
const select = vi.fn();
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
  from.mockReturnValue({ select });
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

    const result = await repository.claimNext("Jamie Rivera", "campaign-1");

    expect(rpc).toHaveBeenCalledWith("claim_next_contact", {
      p_campaign_id: "campaign-1",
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

    expect(await repository.claimNext("Jamie Rivera", "campaign-1")).toBeNull();
  });

  it("returns null when the RPC reports a bare null result", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const repository = new SupabaseContactRepository();

    expect(await repository.claimNext("Jamie Rivera", "campaign-1")).toBeNull();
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

    expect(await repository.claimNext("Jamie Rivera", "campaign-1")).toBeNull();
  });

  it("throws when the RPC returns an error", async () => {
    const rpcError = new Error("connection reset");
    rpc.mockResolvedValue({ data: null, error: rpcError });
    const repository = new SupabaseContactRepository();

    await expect(repository.claimNext("Jamie Rivera", "campaign-1")).rejects.toBe(rpcError);
  });
});

describe("SupabaseContactRepository.countByCampaign", () => {
  it("returns total and contacted counts for the campaign", async () => {
    // The "total" query awaits a single .eq(...) call directly; the
    // "contacted" query chains a second .eq(...) on top of the first, so
    // the two calls to the shared `eq` mock need different return shapes —
    // the first resolves directly (thenable), the second returns a further
    // chainable object whose own `.eq` is what actually resolves.
    const contactedEq = vi.fn().mockResolvedValue({ count: 12, error: null });
    eq.mockReturnValueOnce(Promise.resolve({ count: 40, error: null }));
    eq.mockReturnValueOnce({ eq: contactedEq });

    const repository = new SupabaseContactRepository();
    const result = await repository.countByCampaign("campaign-1");

    expect(from).toHaveBeenCalledWith("contacts");
    expect(select).toHaveBeenCalledWith("id", { count: "exact", head: true });
    expect(eq).toHaveBeenNthCalledWith(1, "campaign_id", "campaign-1");
    expect(eq).toHaveBeenNthCalledWith(2, "campaign_id", "campaign-1");
    expect(contactedEq).toHaveBeenCalledWith("contacted", true);
    expect(result).toEqual({ total: 40, contacted: 12 });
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
      tags: fullContact.tags,
    });
  });

  it("never leaks the phone number or Qomon ID", () => {
    const result = publicContact(fullContact) as Record<string, unknown>;

    expect(result).not.toHaveProperty("phoneE164");
    expect(result).not.toHaveProperty("qomonId");
    expect(JSON.stringify(result)).not.toContain(fullContact.phoneE164);
  });
});
