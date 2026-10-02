import { describe, expect, it } from "vitest";
import { hashPassword } from "@/lib/auth/password";
import type { Campaign, CampaignOwner } from "@/lib/campaigns/domain";
import {
  addCampaignOwner,
  createCampaign,
  findCampaignIdForVolunteerPassword,
  getManagedCampaign,
  listAccessibleCampaigns,
  listCampaignOwners,
  removeCampaignOwner,
  renameCampaign,
  setCampaignCallScript,
  setCampaignPrioritizeDonors,
  setCampaignDeprioritizeMembers,
  setCampaignPassword,
  type CampaignRepository,
} from "@/lib/campaigns/service";

const superAdmin = { id: "admin-super", isSuperAdmin: true };
const owner = { id: "admin-owner", isSuperAdmin: false };
const stranger = { id: "admin-stranger", isSuperAdmin: false };

function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    id: "campaign-1",
    name: "Spring Canvass",
    slug: "spring-canvass",
    callScript: "Hi, I'm calling on behalf of...",
    isActive: true,
    prioritizeDonors: false,
    deprioritizeMembers: false,
    repeatContacts: false,
    syncToQomon: true,
    callbacksEnabled: false,
    createdAt: "2026-08-18T12:00:00.000Z",
    updatedAt: "2026-08-18T12:00:00.000Z",
    ...overrides,
  };
}

class FakeCampaignRepository implements CampaignRepository {
  campaigns = new Map<string, Campaign>();
  ownersByCampaign = new Map<string, Set<string>>();
  adminNames = new Map<string, string>([
    ["admin-owner", "Owner Admin"],
    ["admin-super", "Super Admin"],
  ]);
  created: Array<{
    name: string;
    slug: string;
    passwordHash: string;
    repeatContacts: boolean;
    syncToQomon: boolean;
    callbacksEnabled: boolean;
  }> = [];
  nextId = 1;

  async create(input: {
    name: string;
    slug: string;
    passwordHash: string;
    repeatContacts: boolean;
    syncToQomon: boolean;
    callbacksEnabled: boolean;
  }): Promise<Campaign> {
    this.created.push(input);
    const campaign = makeCampaign({
      id: `campaign-${this.nextId++}`,
      name: input.name,
      slug: input.slug,
      repeatContacts: input.repeatContacts,
      syncToQomon: input.syncToQomon,
      callbacksEnabled: input.callbacksEnabled,
    });
    this.campaigns.set(campaign.id, campaign);
    this.passwordHashes.set(campaign.id, input.passwordHash);
    return campaign;
  }

  async findById(id: string): Promise<Campaign | null> {
    return this.campaigns.get(id) || null;
  }

  async findBySlug(slug: string): Promise<Campaign | null> {
    return [...this.campaigns.values()].find((campaign) => campaign.slug === slug) || null;
  }

  async listAll(): Promise<Campaign[]> {
    return [...this.campaigns.values()];
  }

  async listForOwner(adminId: string): Promise<Campaign[]> {
    return [...this.campaigns.values()].filter((campaign) =>
      this.ownersByCampaign.get(campaign.id)?.has(adminId),
    );
  }

  async listOwners(campaignId: string): Promise<CampaignOwner[]> {
    return [...(this.ownersByCampaign.get(campaignId) || [])].map((adminId) => ({
      adminId,
      name: this.adminNames.get(adminId) || "",
    }));
  }

  async isOwner(campaignId: string, adminId: string): Promise<boolean> {
    return this.ownersByCampaign.get(campaignId)?.has(adminId) || false;
  }

  async addOwner(campaignId: string, adminId: string): Promise<void> {
    const owners = this.ownersByCampaign.get(campaignId) || new Set<string>();
    owners.add(adminId);
    this.ownersByCampaign.set(campaignId, owners);
  }

  async removeOwner(campaignId: string, adminId: string): Promise<void> {
    this.ownersByCampaign.get(campaignId)?.delete(adminId);
  }

  async updateName(campaignId: string, name: string): Promise<void> {
    const campaign = this.campaigns.get(campaignId);
    if (campaign) this.campaigns.set(campaignId, { ...campaign, name });
  }

  async updateCallScript(campaignId: string, callScript: string): Promise<void> {
    const campaign = this.campaigns.get(campaignId);
    if (campaign) this.campaigns.set(campaignId, { ...campaign, callScript });
  }

  async updatePrioritizeDonors(campaignId: string, prioritizeDonors: boolean): Promise<void> {
    const campaign = this.campaigns.get(campaignId);
    if (campaign) this.campaigns.set(campaignId, { ...campaign, prioritizeDonors });
  }

  async updateDeprioritizeMembers(campaignId: string, deprioritizeMembers: boolean): Promise<void> {
    const campaign = this.campaigns.get(campaignId);
    if (campaign) this.campaigns.set(campaignId, { ...campaign, deprioritizeMembers });
  }

  async updateCallbacksEnabled(campaignId: string, callbacksEnabled: boolean): Promise<void> {
    const campaign = this.campaigns.get(campaignId);
    if (campaign) this.campaigns.set(campaignId, { ...campaign, callbacksEnabled });
  }

  passwordHashes = new Map<string, string>();

  async updatePasswordHash(campaignId: string, passwordHash: string): Promise<void> {
    this.passwordHashes.set(campaignId, passwordHash);
  }

  async listActivePasswordHashes(): Promise<Array<{ campaignId: string; passwordHash: string }>> {
    return [...this.campaigns.values()]
      .filter((campaign) => campaign.isActive)
      .map((campaign) => ({
        campaignId: campaign.id,
        passwordHash: this.passwordHashes.get(campaign.id) || "",
      }));
  }
}

describe("createCampaign", () => {
  it("rejects a non-super-admin", async () => {
    const repository = new FakeCampaignRepository();
    await expect(
      createCampaign({ name: "Spring Canvass", volunteerPassword: "long-enough", ownerAdminIds: [] }, owner, repository),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect(repository.created).toEqual([]);
  });

  it("rejects a blank name", async () => {
    const repository = new FakeCampaignRepository();
    await expect(
      createCampaign({ name: "   ", volunteerPassword: "long-enough", ownerAdminIds: [] }, superAdmin, repository),
    ).rejects.toMatchObject({ code: "INVALID_NAME" });
  });

  it("rejects a password shorter than 8 characters", async () => {
    const repository = new FakeCampaignRepository();
    await expect(
      createCampaign({ name: "Spring Canvass", volunteerPassword: "short", ownerAdminIds: [] }, superAdmin, repository),
    ).rejects.toMatchObject({ code: "PASSWORD_TOO_SHORT" });
  });

  it("rejects a password that collides with another active campaign's password", async () => {
    const repository = new FakeCampaignRepository();
    const existing = await repository.create({
      name: "Existing",
      slug: "existing",
      passwordHash: await hashPassword("shared-secret-1"),
      repeatContacts: false,
      syncToQomon: true,
      callbacksEnabled: false,
    });
    await repository.updatePasswordHash(existing.id, await hashPassword("shared-secret-1"));

    await expect(
      createCampaign(
        { name: "Spring Canvass", volunteerPassword: "shared-secret-1", ownerAdminIds: [] },
        superAdmin,
        repository,
      ),
    ).rejects.toMatchObject({ code: "PASSWORD_NOT_UNIQUE" });
  });

  it("creates a campaign with a derived slug, hashed password, and initial owners", async () => {
    const repository = new FakeCampaignRepository();

    const campaign = await createCampaign(
      { name: "Spring Canvass!", volunteerPassword: "long-enough-1", ownerAdminIds: ["admin-owner"] },
      superAdmin,
      repository,
    );

    expect(repository.created).toEqual([
      {
        name: "Spring Canvass!",
        slug: "spring-canvass",
        passwordHash: expect.stringMatching(/^scrypt:/),
        repeatContacts: false,
        syncToQomon: true,
        callbacksEnabled: false,
      },
    ]);
    expect(campaign.name).toBe("Spring Canvass!");
    expect(await repository.isOwner(campaign.id, "admin-owner")).toBe(true);
  });

  // Neither flag has a setter -- flipping sync on a live campaign would
  // silently strand its calls -- so creation is the only place either is ever
  // decided. An omitted flag has to mean "ordinary campaign", and for
  // syncToQomon that means ON: a campaign that says nothing must still reach
  // the CRM, because quietly losing CRM writes is the costly direction.
  it("defaults to consuming contacts and syncing to Qomon", async () => {
    const repository = new FakeCampaignRepository();

    const campaign = await createCampaign(
      { name: "Spring Canvass", volunteerPassword: "long-enough-1", ownerAdminIds: [] },
      superAdmin,
      repository,
    );

    expect(repository.created[0]).toMatchObject({ repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    expect(campaign.repeatContacts).toBe(false);
    expect(campaign.syncToQomon).toBe(true);
  });

  // A demo campaign: repeats and stays out of Qomon.
  it("creates a repeating campaign with syncing switched off", async () => {
    const repository = new FakeCampaignRepository();

    const campaign = await createCampaign(
      {
        name: "Demo Campaign",
        volunteerPassword: "long-enough-1",
        ownerAdminIds: [],
        repeatContacts: true,
        syncToQomon: false,
      },
      superAdmin,
      repository,
    );

    expect(repository.created[0]).toMatchObject({ repeatContacts: true, syncToQomon: false });
    expect(campaign.syncToQomon).toBe(false);
  });

  // A test campaign: repeats like a demo, but deliberately still reaches
  // Qomon so the sync path itself is exercised. This combination is the whole
  // reason the two flags are separate.
  it("creates a repeating campaign that still syncs to Qomon", async () => {
    const repository = new FakeCampaignRepository();

    const campaign = await createCampaign(
      {
        name: "Test Campaign",
        volunteerPassword: "long-enough-1",
        ownerAdminIds: [],
        repeatContacts: true,
      },
      superAdmin,
      repository,
    );

    expect(repository.created[0]).toMatchObject({ repeatContacts: true, syncToQomon: true });
    expect(campaign.repeatContacts).toBe(true);
    expect(campaign.syncToQomon).toBe(true);
  });

  it("appends a numeric suffix when the derived slug is already taken", async () => {
    const repository = new FakeCampaignRepository();
    await repository.create({
      name: "Spring Canvass",
      slug: "spring-canvass",
      passwordHash: "scrypt:aa:bb",
      repeatContacts: false,
      syncToQomon: true,
      callbacksEnabled: false,
    });

    const campaign = await createCampaign(
      { name: "Spring Canvass", volunteerPassword: "long-enough-2", ownerAdminIds: [] },
      superAdmin,
      repository,
    );

    // created[0] is the seed row inserted directly above; created[1] is the
    // one createCampaign() itself produced.
    expect(repository.created[1].slug).toBe("spring-canvass-2");
    expect(campaign.slug).toBe("spring-canvass-2");
  });
});

describe("access control", () => {
  it("getManagedCampaign allows the owner and rejects a stranger", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(campaign.id, owner.id);

    await expect(getManagedCampaign(campaign.id, owner, repository)).resolves.toMatchObject({ id: campaign.id });
    await expect(getManagedCampaign(campaign.id, stranger, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
  });

  it("getManagedCampaign always allows a super-admin", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });

    await expect(getManagedCampaign(campaign.id, superAdmin, repository)).resolves.toMatchObject({ id: campaign.id });
  });

  it("getManagedCampaign rejects an unknown campaign id", async () => {
    const repository = new FakeCampaignRepository();
    await expect(getManagedCampaign("nope", superAdmin, repository)).rejects.toMatchObject({
      code: "CAMPAIGN_NOT_FOUND",
    });
  });

  it("listAccessibleCampaigns returns every campaign for a super-admin and only owned ones otherwise", async () => {
    const repository = new FakeCampaignRepository();
    const owned = await repository.create({ name: "Owned", slug: "owned", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.create({ name: "Not owned", slug: "not-owned", passwordHash: "scrypt:cc:dd", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(owned.id, owner.id);

    expect(await listAccessibleCampaigns(owner, repository)).toEqual([owned]);
    expect((await listAccessibleCampaigns(superAdmin, repository)).length).toBe(2);
  });

  it("renameCampaign and setCampaignCallScript reject a stranger", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });

    await expect(renameCampaign(campaign.id, "New name", stranger, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(setCampaignCallScript(campaign.id, "New script", stranger, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(setCampaignPrioritizeDonors(campaign.id, true, stranger, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(setCampaignDeprioritizeMembers(campaign.id, true, stranger, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
  });

  it("setCampaignPrioritizeDonors toggles the flag for an owner", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(campaign.id, owner.id);

    expect((await repository.findById(campaign.id))?.prioritizeDonors).toBe(false);
    await setCampaignPrioritizeDonors(campaign.id, true, owner, repository);
    expect((await repository.findById(campaign.id))?.prioritizeDonors).toBe(true);
    await setCampaignPrioritizeDonors(campaign.id, false, owner, repository);
    expect((await repository.findById(campaign.id))?.prioritizeDonors).toBe(false);
  });

  it("setCampaignDeprioritizeMembers toggles independently of donor priority", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(campaign.id, owner.id);

    await setCampaignDeprioritizeMembers(campaign.id, true, owner, repository);
    const after = await repository.findById(campaign.id);
    expect(after?.deprioritizeMembers).toBe(true);
    expect(after?.prioritizeDonors).toBe(false);
  });

  it("renameCampaign trims and rejects a blank name", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(campaign.id, owner.id);

    await renameCampaign(campaign.id, "  New Name  ", owner, repository);
    expect((await repository.findById(campaign.id))?.name).toBe("New Name");

    await expect(renameCampaign(campaign.id, "   ", owner, repository)).rejects.toMatchObject({
      code: "INVALID_NAME",
    });
  });

  it("addCampaignOwner and removeCampaignOwner require a super-admin even for the campaign's own owner", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(campaign.id, owner.id);

    await expect(addCampaignOwner(campaign.id, "admin-new", owner, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });

    await addCampaignOwner(campaign.id, "admin-new", superAdmin, repository);
    expect(await repository.isOwner(campaign.id, "admin-new")).toBe(true);

    await removeCampaignOwner(campaign.id, "admin-new", superAdmin, repository);
    expect(await repository.isOwner(campaign.id, "admin-new")).toBe(false);
  });

  it("listCampaignOwners rejects a stranger and returns owners for an authorized actor", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(campaign.id, owner.id);

    await expect(listCampaignOwners(campaign.id, stranger, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    expect(await listCampaignOwners(campaign.id, owner, repository)).toEqual([
      { adminId: "admin-owner", name: "Owner Admin" },
    ]);
  });
});

describe("setCampaignPassword", () => {
  it("rejects a password shorter than 8 characters", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(campaign.id, owner.id);

    await expect(setCampaignPassword(campaign.id, "short", owner, repository)).rejects.toMatchObject({
      code: "PASSWORD_TOO_SHORT",
    });
  });

  it("rejects a password that collides with a different active campaign", async () => {
    const repository = new FakeCampaignRepository();
    const other = await repository.create({ name: "Other", slug: "other", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.updatePasswordHash(other.id, await hashPassword("shared-secret-2"));
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:cc:dd", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(campaign.id, owner.id);

    await expect(
      setCampaignPassword(campaign.id, "shared-secret-2", owner, repository),
    ).rejects.toMatchObject({ code: "PASSWORD_NOT_UNIQUE" });
  });

  it("allows re-saving a campaign's own current password (excluded from the collision check)", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(campaign.id, owner.id);
    await repository.updatePasswordHash(campaign.id, await hashPassword("same-password-1"));

    await expect(setCampaignPassword(campaign.id, "same-password-1", owner, repository)).resolves.toBeUndefined();
  });

  it("updates the password hash on success", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.addOwner(campaign.id, owner.id);

    await setCampaignPassword(campaign.id, "new-password-123", owner, repository);

    const stored = repository.passwordHashes.get(campaign.id);
    expect(stored).toMatch(/^scrypt:/);
    expect(stored).not.toBe("scrypt:aa:bb");
  });
});

describe("findCampaignIdForVolunteerPassword", () => {
  it("returns the id of the active campaign whose password matches", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.updatePasswordHash(campaign.id, await hashPassword("volunteer-password-1"));

    expect(await findCampaignIdForVolunteerPassword("volunteer-password-1", repository)).toBe(campaign.id);
  });

  it("returns null when no active campaign's password matches", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.create({ name: "Spring Canvass", slug: "spring-canvass", passwordHash: "scrypt:aa:bb", repeatContacts: false, syncToQomon: true, callbacksEnabled: false });
    await repository.updatePasswordHash(campaign.id, await hashPassword("volunteer-password-1"));

    expect(await findCampaignIdForVolunteerPassword("wrong-password", repository)).toBeNull();
  });
});
