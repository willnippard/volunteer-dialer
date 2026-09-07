import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_FORM_CONFIG } from "@/lib/campaigns/form-config";

const single = vi.fn();
const maybeSingle = vi.fn();
const order = vi.fn();
const eq = vi.fn();
const select = vi.fn();
const insert = vi.fn();
const update = vi.fn();
const del = vi.fn();
const upsert = vi.fn();
const from = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ from }),
}));

// SupabaseCampaignRepository must be imported after the mock above is
// registered so its module-level `createAdminSupabaseClient()` call picks up
// the mocked client.
const { SupabaseCampaignRepository } = await import("@/lib/campaigns/supabase-repository");

const campaignRow = {
  id: "campaign-1",
  name: "Spring Canvass",
  slug: "spring-canvass",
  call_script: "Hi, I'm calling on behalf of...",
  form_config: DEFAULT_FORM_CONFIG,
  is_active: true,
  created_at: "2026-08-18T12:00:00.000Z",
  updated_at: "2026-08-18T12:00:00.000Z",
};

const expectedCampaign = {
  id: "campaign-1",
  name: "Spring Canvass",
  slug: "spring-canvass",
  callScript: "Hi, I'm calling on behalf of...",
  formConfig: DEFAULT_FORM_CONFIG,
  isActive: true,
  createdAt: "2026-08-18T12:00:00.000Z",
  updatedAt: "2026-08-18T12:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue({ select, insert, update, delete: del, upsert });
  select.mockReturnValue({ eq, order, single, maybeSingle });
  eq.mockReturnValue({ eq, maybeSingle, single });
  insert.mockReturnValue({ select });
  update.mockReturnValue({ eq });
  del.mockReturnValue({ eq });
});

describe("SupabaseCampaignRepository.create", () => {
  it("inserts and maps the returned row to a Campaign", async () => {
    single.mockResolvedValue({ data: campaignRow, error: null });
    const repository = new SupabaseCampaignRepository();

    const result = await repository.create({
      name: "Spring Canvass",
      slug: "spring-canvass",
      passwordHash: "scrypt:aa:bb",
    });

    expect(from).toHaveBeenCalledWith("campaigns");
    expect(insert).toHaveBeenCalledWith({
      name: "Spring Canvass",
      slug: "spring-canvass",
      volunteer_password_hash: "scrypt:aa:bb",
    });
    expect(result).toEqual(expectedCampaign);
  });

  it("throws when the insert returns an error", async () => {
    const dbError = new Error("boom");
    single.mockResolvedValue({ data: null, error: dbError });
    const repository = new SupabaseCampaignRepository();

    await expect(
      repository.create({ name: "x", slug: "x", passwordHash: "scrypt:aa:bb" }),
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

describe("SupabaseCampaignRepository owners", () => {
  it("isOwner returns true when a row is found and false otherwise", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { admin_id: "admin-1" }, error: null });
    maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const repository = new SupabaseCampaignRepository();

    expect(await repository.isOwner("campaign-1", "admin-1")).toBe(true);
    expect(await repository.isOwner("campaign-1", "admin-2")).toBe(false);
  });

  it("addOwner upserts a campaign_owners row", async () => {
    upsert.mockResolvedValue({ error: null });
    const repository = new SupabaseCampaignRepository();

    await repository.addOwner("campaign-1", "admin-1");

    expect(from).toHaveBeenCalledWith("campaign_owners");
    expect(upsert).toHaveBeenCalledWith(
      { campaign_id: "campaign-1", admin_id: "admin-1" },
      { onConflict: "campaign_id,admin_id" },
    );
  });

  it("removeOwner deletes the matching campaign_owners row", async () => {
    eq.mockReturnValue({ eq: vi.fn().mockResolvedValue({ error: null }) });
    const repository = new SupabaseCampaignRepository();

    await repository.removeOwner("campaign-1", "admin-1");

    expect(from).toHaveBeenCalledWith("campaign_owners");
    expect(del).toHaveBeenCalled();
  });
});

describe("SupabaseCampaignRepository.updateFormConfig", () => {
  it("updates the form_config column", async () => {
    eq.mockResolvedValue({ error: null });
    const repository = new SupabaseCampaignRepository();

    await repository.updateFormConfig("campaign-1", DEFAULT_FORM_CONFIG);

    expect(from).toHaveBeenCalledWith("campaigns");
    expect(update).toHaveBeenCalledWith({ form_config: DEFAULT_FORM_CONFIG });
    expect(eq).toHaveBeenCalledWith("id", "campaign-1");
  });

  it("throws when the update fails", async () => {
    const dbError = new Error("boom");
    eq.mockResolvedValue({ error: dbError });
    const repository = new SupabaseCampaignRepository();

    await expect(repository.updateFormConfig("campaign-1", DEFAULT_FORM_CONFIG)).rejects.toBe(dbError);
  });
});
