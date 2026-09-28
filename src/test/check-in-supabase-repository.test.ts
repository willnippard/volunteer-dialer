import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.fn();
const from = vi.fn();
const insert = vi.fn();
const select = vi.fn();
const single = vi.fn();
const update = vi.fn();
const eq = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ rpc, from }),
}));

const { SupabaseCheckInRepository } = await import("@/lib/check-in/supabase-repository");

const EVENT = "mike-party-registration";

beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue({ insert, update });
  insert.mockReturnValue({ select });
  select.mockReturnValue({ single });
  update.mockReturnValue({ eq });
  eq.mockResolvedValue({ error: null });
});

describe("searchContacts", () => {
  it("hands the folded tokens to the search function and maps the rows", async () => {
    rpc.mockResolvedValue({
      data: [
        {
          id: "c1",
          // PostgREST can serialize bigint as a string; the repository must not
          // leak that into the app as "168235051".
          qomon_id: "168235051",
          first_name: "Avalon",
          last_name: "Nicholls",
          city: "Kitchener",
          membership_status: null,
          registered: false,
          is_member: true,
          checked_in_at: null,
          checked_in_by: null,
        },
      ],
      error: null,
    });

    const result = await new SupabaseCheckInRepository().searchContacts(
      ["avalon", "nicholls"],
      EVENT,
      50,
    );

    expect(rpc).toHaveBeenCalledWith("event_contact_search", {
      p_event_key: EVENT,
      p_tokens: ["avalon", "nicholls"],
      p_limit: 50,
    });
    expect(result).toEqual([
      {
        id: "c1",
        qomonId: 168235051,
        firstName: "Avalon",
        lastName: "Nicholls",
        city: "Kitchener",
        membershipStatus: null,
        registered: false,
        isMember: true,
        checkedInAt: null,
        checkedInBy: null,
      },
    ]);
  });

  it("keeps a walk-in's missing Qomon id as null rather than turning it into 0", async () => {
    rpc.mockResolvedValue({
      data: [
        {
          id: "w1",
          qomon_id: null,
          first_name: "Duncan",
          last_name: "Clemens",
          city: null,
          membership_status: null,
          registered: false,
          checked_in_at: "2026-09-28T23:15:00.000Z",
          checked_in_by: "Samm",
        },
      ],
      error: null,
    });

    const [row] = await new SupabaseCheckInRepository().searchContacts(["dun"], EVENT, 50);

    expect(row.qomonId).toBeNull();
  });

  it("returns nothing when the function yields no rows", async () => {
    rpc.mockResolvedValue({ data: null, error: null });

    expect(await new SupabaseCheckInRepository().searchContacts(["zz"], EVENT, 50)).toEqual([]);
  });

  it("surfaces a database error instead of silently showing an empty door list", async () => {
    rpc.mockResolvedValue({ data: null, error: new Error("boom") });

    await expect(
      new SupabaseCheckInRepository().searchContacts(["zz"], EVENT, 50),
    ).rejects.toThrow("boom");
  });
});

describe("checkIn", () => {
  it("returns only the people the insert actually created", async () => {
    rpc.mockResolvedValue({
      data: [{ event_contact_id: "c2" }],
      error: null,
    });

    const result = await new SupabaseCheckInRepository().checkIn(EVENT, ["c1", "c2"], "Samm");

    expect(rpc).toHaveBeenCalledWith("event_check_in", {
      p_event_key: EVENT,
      p_contact_ids: ["c1", "c2"],
      p_staff_name: "Samm",
    });
    expect(result).toEqual(["c2"]);
  });

  it("treats a fully-duplicate batch as nothing newly inserted", async () => {
    rpc.mockResolvedValue({ data: [], error: null });

    expect(await new SupabaseCheckInRepository().checkIn(EVENT, ["c1"], "Samm")).toEqual([]);
  });
});

describe("createWalkIn", () => {
  it("stores the folded search text and marks the row as a walk-in", async () => {
    single.mockResolvedValue({
      data: {
        id: "w1",
        qomon_id: null,
        first_name: "Éloïse",
        last_name: "Clemens",
        city: null,
        membership_status: null,
        registered: false,
      },
      error: null,
    });

    const result = await new SupabaseCheckInRepository().createWalkIn({
      firstName: "Éloïse",
      lastName: "Clemens",
      email: null,
      mobileE164: "+16135550102",
      notes: "Asked about volunteering.",
    });

    expect(from).toHaveBeenCalledWith("event_contacts");
    expect(insert).toHaveBeenCalledWith({
      first_name: "Éloïse",
      last_name: "Clemens",
      email: null,
      mobile_e164: "+16135550102",
      notes: "Asked about volunteering.",
      source: "walk_in",
      search_text: " eloise clemens ",
    });
    expect(result).toEqual({
      id: "w1",
      qomonId: null,
      firstName: "Éloïse",
      lastName: "Clemens",
      city: null,
      membershipStatus: null,
      registered: false,
      isMember: false,
      checkedInAt: null,
      checkedInBy: null,
    });
  });
});

describe("listPendingQomonPushes", () => {
  it("maps pending rows, normalizing the bigint contact id", async () => {
    rpc.mockResolvedValue({
      data: [
        {
          check_in_id: "ci1",
          qomon_id: "168235051",
          checked_in_by: "Samm",
          checked_in_at: "2026-09-28T23:15:00.000Z",
        },
      ],
      error: null,
    });

    expect(await new SupabaseCheckInRepository().listPendingQomonPushes(EVENT)).toEqual([
      {
        checkInId: "ci1",
        qomonId: 168235051,
        checkedInBy: "Samm",
        checkedInAt: "2026-09-28T23:15:00.000Z",
      },
    ]);
  });
});

describe("push bookkeeping", () => {
  it("clears any previous error when a push finally succeeds", async () => {
    await new SupabaseCheckInRepository().markPushed("ci1");

    expect(from).toHaveBeenCalledWith("event_check_ins");
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ qomon_error: null, qomon_synced_at: expect.any(String) }),
    );
    expect(eq).toHaveBeenCalledWith("id", "ci1");
  });

  it("records the failure reason without marking the row synced", async () => {
    await new SupabaseCheckInRepository().markPushFailed("ci1", "Qomon 500");

    expect(update).toHaveBeenCalledWith({ qomon_error: "Qomon 500" });
    expect(eq).toHaveBeenCalledWith("id", "ci1");
  });
});
