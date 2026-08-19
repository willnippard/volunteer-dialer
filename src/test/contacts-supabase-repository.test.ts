import { describe, expect, it, vi } from "vitest";

const rpc = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ rpc }),
}));

// SupabaseContactRepository must be imported after the mock above is registered so its
// module-level `createAdminSupabaseClient()` call picks up the mocked client.
const { SupabaseContactRepository } = await import("@/lib/contacts/supabase-repository");

const contactRow = {
  id: "44444444-4444-4444-8444-444444444444",
  qomon_id: 555,
  first_name: "Alex",
  last_name: "Chen",
  phone_e164: "+14165550198",
  total_donations: 120,
  member_status: "Member",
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
  contacted: null,
  contacted_at: null,
  claimed_by: null,
  claimed_at: null,
};

describe("SupabaseContactRepository.claimNext", () => {
  it("maps a claimed contact row to a Contact", async () => {
    rpc.mockResolvedValue({ data: [contactRow], error: null });
    const repository = new SupabaseContactRepository();

    const result = await repository.claimNext("Jamie Rivera");

    expect(rpc).toHaveBeenCalledWith("claim_next_contact", { p_volunteer_name: "Jamie Rivera" });
    expect(result).toEqual({
      id: contactRow.id,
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
    });
  });

  it("returns null when the RPC reports no rows", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    const repository = new SupabaseContactRepository();

    expect(await repository.claimNext("Jamie Rivera")).toBeNull();
  });

  it("returns null when the RPC reports a bare null result", async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const repository = new SupabaseContactRepository();

    expect(await repository.claimNext("Jamie Rivera")).toBeNull();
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

    expect(await repository.claimNext("Jamie Rivera")).toBeNull();
  });

  it("throws when the RPC returns an error", async () => {
    const rpcError = new Error("connection reset");
    rpc.mockResolvedValue({ data: null, error: rpcError });
    const repository = new SupabaseContactRepository();

    await expect(repository.claimNext("Jamie Rivera")).rejects.toBe(rpcError);
  });
});
