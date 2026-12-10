import { beforeEach, describe, expect, it, vi } from "vitest";

const single = vi.fn();
const maybeSingle = vi.fn();
const order = vi.fn();
const eq = vi.fn();
const select = vi.fn();
const insert = vi.fn();
const update = vi.fn();
const from = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ from }),
}));

// SupabaseCampaignRepository must be imported after the mock above is
// registered so its module-level `createAdminSupabaseClient()` call picks up
// the mocked client.
const { SupabaseCampaignRepository } = await import("@/phonebank/lib/campaigns/supabase-repository");

const campaignRow = {
  id: "campaign-1",
  org_id: "org-1",
  name: "Spring Canvass",
  slug: "spring-canvass",
  call_script: "Hi, I'm calling on behalf of...",
  is_active: true,
  prioritize_donors: false,
  deprioritize_members: false,
  repeat_contacts: false,
  sync_to_qomon: true,
  callbacks_enabled: false,
  require_roster: false,
  created_at: "2026-08-18T12:00:00.000Z",
  updated_at: "2026-08-18T12:00:00.000Z",
};

const expectedCampaign = {
  id: "campaign-1",
  orgId: "org-1",
  name: "Spring Canvass",
  slug: "spring-canvass",
  callScript: "Hi, I'm calling on behalf of...",
  isActive: true,
  prioritizeDonors: false,
  deprioritizeMembers: false,
  repeatContacts: false,
  syncToQomon: true,
  callbacksEnabled: false,
  requireRoster: false,
  createdAt: "2026-08-18T12:00:00.000Z",
  updatedAt: "2026-08-18T12:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue({ select, insert, update });
  select.mockReturnValue({ eq, order, single, maybeSingle });
  eq.mockReturnValue({ eq, maybeSingle, single });
  insert.mockReturnValue({ select });
  update.mockReturnValue({ eq });
});

describe("SupabaseCampaignRepository.create", () => {
  it("inserts into the actor's organization and maps the returned row to a Campaign", async () => {
    single.mockResolvedValue({ data: campaignRow, error: null });
    const repository = new SupabaseCampaignRepository();

    const result = await repository.create({
      orgId: "org-1",
      name: "Spring Canvass",
      slug: "spring-canvass",
      passwordHash: "scrypt:aa:bb",
      repeatContacts: false,
      syncToQomon: true,
      callbacksEnabled: false,
    });

    expect(from).toHaveBeenCalledWith("campaigns");
    expect(insert).toHaveBeenCalledWith({
      org_id: "org-1",
      name: "Spring Canvass",
      slug: "spring-canvass",
      volunteer_password_hash: "scrypt:aa:bb",
      repeat_contacts: false,
      sync_to_qomon: true,
      callbacks_enabled: false,
    });
    expect(result).toEqual(expectedCampaign);
  });

  // Both flags are fixed at creation time -- there is no setter for either --
  // so this insert is the only place they can ever be set.
  it("writes both flags on insert", async () => {
    single.mockResolvedValue({
      data: { ...campaignRow, repeat_contacts: true, sync_to_qomon: false },
      error: null,
    });
    const repository = new SupabaseCampaignRepository();

    const result = await repository.create({
      orgId: "org-1",
      name: "Demo Campaign",
      slug: "demo-campaign",
      passwordHash: "scrypt:aa:bb",
      repeatContacts: true,
      syncToQomon: false,
      callbacksEnabled: false,
    });

    expect(insert).toHaveBeenCalledWith({
      org_id: "org-1",
      name: "Demo Campaign",
      slug: "demo-campaign",
      volunteer_password_hash: "scrypt:aa:bb",
      repeat_contacts: true,
      sync_to_qomon: false,
      callbacks_enabled: false,
    });
    expect(result.repeatContacts).toBe(true);
    expect(result.syncToQomon).toBe(false);
  });

  it("throws when the insert returns an error", async () => {
    const dbError = new Error("boom");
    single.mockResolvedValue({ data: null, error: dbError });
    const repository = new SupabaseCampaignRepository();

    await expect(
      repository.create({
        orgId: "org-1",
        name: "x",
        slug: "x",
        passwordHash: "scrypt:aa:bb",
        repeatContacts: false,
        syncToQomon: true,
        callbacksEnabled: false,
      }),
    ).rejects.toBe(dbError);
  });
});

describe("SupabaseCampaignRepository.findById / findBySlug", () => {
  it("returns null when no row matches", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });
    const repository = new SupabaseCampaignRepository();

    expect(await repository.findById("nope")).toBeNull();
    expect(await repository.findBySlug("nope")).toBeNull();
  });

  it("maps a found row", async () => {
    maybeSingle.mockResolvedValue({ data: campaignRow, error: null });
    const repository = new SupabaseCampaignRepository();

    expect(await repository.findById("campaign-1")).toEqual(expectedCampaign);
  });
});

describe("SupabaseCampaignRepository.listActivePasswordHashes", () => {
  it("maps rows to {campaignId, passwordHash}", async () => {
    order.mockResolvedValue({
      data: [{ id: "campaign-1", volunteer_password_hash: "scrypt:aa:bb" }],
      error: null,
    });
    eq.mockReturnValue({ order });
    const repository = new SupabaseCampaignRepository();

    const result = await repository.listActivePasswordHashes();

    expect(select).toHaveBeenCalledWith("id, volunteer_password_hash");
    expect(eq).toHaveBeenCalledWith("is_active", true);
    expect(result).toEqual([{ campaignId: "campaign-1", passwordHash: "scrypt:aa:bb" }]);
  });
});

describe("SupabaseCampaignRepository.listByOrg", () => {
  it("lists only the organization's campaigns, ordered by name", async () => {
    order.mockResolvedValue({ data: [campaignRow], error: null });
    eq.mockReturnValue({ order });
    const repository = new SupabaseCampaignRepository();

    const result = await repository.listByOrg("org-1");

    expect(from).toHaveBeenCalledWith("campaigns");
    expect(select).toHaveBeenCalledWith(expect.stringContaining("org_id"));
    expect(select).toHaveBeenCalledWith(expect.stringContaining("require_roster"));
    expect(eq).toHaveBeenCalledWith("org_id", "org-1");
    expect(order).toHaveBeenCalledWith("name");
    expect(result).toEqual([expectedCampaign]);
  });

  it("throws when the query returns an error", async () => {
    const dbError = new Error("boom");
    order.mockResolvedValue({ data: null, error: dbError });
    eq.mockReturnValue({ order });
    const repository = new SupabaseCampaignRepository();

    await expect(repository.listByOrg("org-1")).rejects.toBe(dbError);
  });
});

describe("SupabaseCampaignRepository.updateActive / updateRequireRoster", () => {
  it("updateActive writes is_active for the campaign", async () => {
    eq.mockResolvedValue({ error: null });
    const repository = new SupabaseCampaignRepository();

    await repository.updateActive("campaign-1", false);

    expect(from).toHaveBeenCalledWith("campaigns");
    expect(update).toHaveBeenCalledWith({ is_active: false });
    expect(eq).toHaveBeenCalledWith("id", "campaign-1");
  });

  it("updateRequireRoster writes require_roster for the campaign", async () => {
    eq.mockResolvedValue({ error: null });
    const repository = new SupabaseCampaignRepository();

    await repository.updateRequireRoster("campaign-1", true);

    expect(update).toHaveBeenCalledWith({ require_roster: true });
    expect(eq).toHaveBeenCalledWith("id", "campaign-1");
  });

  it("throws when the update returns an error", async () => {
    const dbError = new Error("boom");
    eq.mockResolvedValue({ error: dbError });
    const repository = new SupabaseCampaignRepository();

    await expect(repository.updateActive("campaign-1", true)).rejects.toBe(dbError);
    await expect(repository.updateRequireRoster("campaign-1", true)).rejects.toBe(dbError);
  });
});
