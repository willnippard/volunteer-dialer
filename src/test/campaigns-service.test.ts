import { describe, expect, it } from "vitest";
import type { StaffActor } from "@/lib/auth/actor";
import { hashPassword } from "@/lib/auth/password";
import type { Campaign } from "@/phonebank/lib/campaigns/domain";
import {
  createCampaign,
  findCampaignIdForVolunteerPassword,
  getCampaignForSettings,
  getManagedCampaign,
  listAccessibleCampaigns,
  renameCampaign,
  setCampaignActive,
  setCampaignCallbacksEnabled,
  setCampaignCallScript,
  setCampaignPrioritizeDonors,
  setCampaignDeprioritizeMembers,
  setCampaignPassword,
  setCampaignRequireRoster,
  type CampaignRepository,
} from "@/phonebank/lib/campaigns/service";
import { ALL_PERMISSIONS, NO_PERMISSIONS, type PermissionSet } from "@/lib/organizations/domain";

function makeActor(overrides: Partial<StaffActor> = {}): StaffActor {
  return {
    staffId: "staff-1",
    name: "Staff",
    isSuperAdmin: false,
    mustChangePassword: false,
    orgId: "org-1",
    role: "organizer",
    permissions: NO_PERMISSIONS,
    ...overrides,
  };
}

function organizerWith(permissions: Partial<PermissionSet>, orgId = "org-1"): StaffActor {
  return makeActor({ orgId, permissions: { ...NO_PERMISSIONS, ...permissions } });
}

const orgAdmin = makeActor({ staffId: "staff-admin", role: "org_admin", permissions: ALL_PERMISSIONS });
// An org admin's effective permissions are all true regardless of what's
// stored, but hasPermission() must not depend on that.
const orgAdminWithNoStoredPermissions = makeActor({ staffId: "staff-admin-2", role: "org_admin" });
const settingsOrganizer = organizerWith({ phonebank_settings: true });
const launchOrganizer = organizerWith({ phonebank_launch: true });
const plainOrganizer = organizerWith({});
const otherOrgAdmin = makeActor({
  staffId: "staff-other",
  orgId: "org-2",
  role: "org_admin",
  permissions: ALL_PERMISSIONS,
});

function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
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
    simulateCalls: false,
    createdAt: "2026-08-18T12:00:00.000Z",
    updatedAt: "2026-08-18T12:00:00.000Z",
    ...overrides,
  };
}

type CreateInput = Parameters<CampaignRepository["create"]>[0];

class FakeCampaignRepository implements CampaignRepository {
  campaigns = new Map<string, Campaign>();
  created: CreateInput[] = [];
  nextId = 1;

  async create(input: CreateInput): Promise<Campaign> {
    this.created.push(input);
    const campaign = makeCampaign({
      id: `campaign-${this.nextId++}`,
      orgId: input.orgId,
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

  // Seeds a campaign directly, bypassing the service.
  async seed(name: string, orgId = "org-1", passwordHash = "scrypt:aa:bb"): Promise<Campaign> {
    return this.create({
      orgId,
      name,
      slug: name.toLowerCase().replace(/\s+/g, "-"),
      passwordHash,
      repeatContacts: false,
      syncToQomon: true,
      callbacksEnabled: false,
    });
  }

  async findById(id: string): Promise<Campaign | null> {
    return this.campaigns.get(id) || null;
  }

  async findBySlug(slug: string): Promise<Campaign | null> {
    return [...this.campaigns.values()].find((campaign) => campaign.slug === slug) || null;
  }

  async listByOrg(orgId: string): Promise<Campaign[]> {
    return [...this.campaigns.values()].filter((campaign) => campaign.orgId === orgId);
  }

  private patch(campaignId: string, changes: Partial<Campaign>) {
    const campaign = this.campaigns.get(campaignId);
    if (campaign) this.campaigns.set(campaignId, { ...campaign, ...changes });
  }

  async updateName(campaignId: string, name: string): Promise<void> {
    this.patch(campaignId, { name });
  }

  async updateCallScript(campaignId: string, callScript: string): Promise<void> {
    this.patch(campaignId, { callScript });
  }

  async updatePrioritizeDonors(campaignId: string, prioritizeDonors: boolean): Promise<void> {
    this.patch(campaignId, { prioritizeDonors });
  }

  async updateDeprioritizeMembers(campaignId: string, deprioritizeMembers: boolean): Promise<void> {
    this.patch(campaignId, { deprioritizeMembers });
  }

  async updateCallbacksEnabled(campaignId: string, callbacksEnabled: boolean): Promise<void> {
    this.patch(campaignId, { callbacksEnabled });
  }

  async updateActive(campaignId: string, isActive: boolean): Promise<void> {
    this.patch(campaignId, { isActive });
  }

  async updateRequireRoster(campaignId: string, requireRoster: boolean): Promise<void> {
    this.patch(campaignId, { requireRoster });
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
  it("rejects an organizer, even one holding every permission", async () => {
    const repository = new FakeCampaignRepository();
    await expect(
      createCampaign({ name: "Spring Canvass", volunteerPassword: "long-enough" }, plainOrganizer, repository),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    await expect(
      createCampaign(
        { name: "Spring Canvass", volunteerPassword: "long-enough" },
        makeActor({ permissions: ALL_PERMISSIONS }),
        repository,
      ),
    ).rejects.toMatchObject({ code: "NOT_AUTHORIZED" });
    expect(repository.created).toEqual([]);
  });

  it("rejects a blank name", async () => {
    const repository = new FakeCampaignRepository();
    await expect(
      createCampaign({ name: "   ", volunteerPassword: "long-enough" }, orgAdmin, repository),
    ).rejects.toMatchObject({ code: "INVALID_NAME" });
  });

  it("rejects a password shorter than 8 characters", async () => {
    const repository = new FakeCampaignRepository();
    await expect(
      createCampaign({ name: "Spring Canvass", volunteerPassword: "short" }, orgAdmin, repository),
    ).rejects.toMatchObject({ code: "PASSWORD_TOO_SHORT" });
  });

  it("rejects a password that collides with another active campaign's password", async () => {
    const repository = new FakeCampaignRepository();
    await repository.seed("Existing", "org-1", await hashPassword("shared-secret-1"));

    await expect(
      createCampaign({ name: "Spring Canvass", volunteerPassword: "shared-secret-1" }, orgAdmin, repository),
    ).rejects.toMatchObject({ code: "PASSWORD_NOT_UNIQUE" });
  });

  it("creates a campaign in the org admin's organization with a derived slug and hashed password", async () => {
    const repository = new FakeCampaignRepository();

    const campaign = await createCampaign(
      { name: "Spring Canvass!", volunteerPassword: "long-enough-1" },
      orgAdmin,
      repository,
    );

    expect(repository.created).toEqual([
      {
        orgId: "org-1",
        name: "Spring Canvass!",
        slug: "spring-canvass",
        passwordHash: expect.stringMatching(/^scrypt:/),
        repeatContacts: false,
        syncToQomon: true,
        callbacksEnabled: false,
      },
    ]);
    expect(campaign.name).toBe("Spring Canvass!");
    expect(campaign.orgId).toBe("org-1");
  });

  it("creates in whichever organization a super admin is working in", async () => {
    const repository = new FakeCampaignRepository();
    const superAdmin = makeActor({ isSuperAdmin: true, orgId: "org-7", role: "org_admin", permissions: ALL_PERMISSIONS });

    const campaign = await createCampaign(
      { name: "Spring Canvass", volunteerPassword: "long-enough-1" },
      superAdmin,
      repository,
    );

    expect(campaign.orgId).toBe("org-7");
  });

  // Neither flag has a setter -- flipping sync on a live campaign would
  // silently strand its calls -- so creation is the only place either is ever
  // decided. An omitted flag has to mean "ordinary campaign", and for
  // syncToQomon that means ON: a campaign that says nothing must still reach
  // the CRM, because quietly losing CRM writes is the costly direction.
  it("defaults to consuming contacts and syncing to Qomon", async () => {
    const repository = new FakeCampaignRepository();

    const campaign = await createCampaign(
      { name: "Spring Canvass", volunteerPassword: "long-enough-1" },
      orgAdmin,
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
        repeatContacts: true,
        syncToQomon: false,
      },
      orgAdmin,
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
        repeatContacts: true,
      },
      orgAdmin,
      repository,
    );

    expect(repository.created[0]).toMatchObject({ repeatContacts: true, syncToQomon: true });
    expect(campaign.repeatContacts).toBe(true);
    expect(campaign.syncToQomon).toBe(true);
  });

  it("appends a numeric suffix when the derived slug is already taken", async () => {
    const repository = new FakeCampaignRepository();
    await repository.seed("Spring Canvass");

    const campaign = await createCampaign(
      { name: "Spring Canvass", volunteerPassword: "long-enough-2" },
      orgAdmin,
      repository,
    );

    // created[0] is the seed row inserted directly above; created[1] is the
    // one createCampaign() itself produced.
    expect(repository.created[1].slug).toBe("spring-canvass-2");
    expect(campaign.slug).toBe("spring-canvass-2");
  });
});

describe("access control", () => {
  it("getManagedCampaign lets any staff member in the organization read, with or without permissions", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    await expect(getManagedCampaign(campaign.id, plainOrganizer, repository)).resolves.toMatchObject({
      id: campaign.id,
    });
    await expect(getManagedCampaign(campaign.id, orgAdmin, repository)).resolves.toMatchObject({ id: campaign.id });
  });

  it("getManagedCampaign rejects an unknown campaign id", async () => {
    const repository = new FakeCampaignRepository();
    await expect(getManagedCampaign("nope", orgAdmin, repository)).rejects.toMatchObject({
      code: "CAMPAIGN_NOT_FOUND",
    });
  });

  // Indistinguishable from a missing id, so ids can't be probed across
  // organizations.
  it("a campaign in another organization reads as not found, even to another organization's admin", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass", "org-1");

    await expect(getManagedCampaign(campaign.id, otherOrgAdmin, repository)).rejects.toMatchObject({
      code: "CAMPAIGN_NOT_FOUND",
    });
    await expect(getCampaignForSettings(campaign.id, otherOrgAdmin, repository)).rejects.toMatchObject({
      code: "CAMPAIGN_NOT_FOUND",
    });
    await expect(renameCampaign(campaign.id, "Hijacked", otherOrgAdmin, repository)).rejects.toMatchObject({
      code: "CAMPAIGN_NOT_FOUND",
    });
    await expect(setCampaignActive(campaign.id, false, otherOrgAdmin, repository)).rejects.toMatchObject({
      code: "CAMPAIGN_NOT_FOUND",
    });
    await expect(setCampaignRequireRoster(campaign.id, true, otherOrgAdmin, repository)).rejects.toMatchObject({
      code: "CAMPAIGN_NOT_FOUND",
    });
    await expect(setCampaignPassword(campaign.id, "new-password-123", otherOrgAdmin, repository)).rejects.toMatchObject({
      code: "CAMPAIGN_NOT_FOUND",
    });
    expect(await repository.findById(campaign.id)).toMatchObject({
      name: "Spring Canvass",
      isActive: true,
      requireRoster: false,
    });
  });

  it("listAccessibleCampaigns returns only the actor's organization's campaigns", async () => {
    const repository = new FakeCampaignRepository();
    const mine = await repository.seed("Mine", "org-1");
    const theirs = await repository.seed("Theirs", "org-2");

    expect(await listAccessibleCampaigns(plainOrganizer, repository)).toEqual([mine]);
    expect(await listAccessibleCampaigns(otherOrgAdmin, repository)).toEqual([theirs]);
  });

  it("settings setters reject an organizer without phonebank_settings", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    await expect(renameCampaign(campaign.id, "New name", plainOrganizer, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(setCampaignCallScript(campaign.id, "New script", plainOrganizer, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(setCampaignPrioritizeDonors(campaign.id, true, plainOrganizer, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(setCampaignDeprioritizeMembers(campaign.id, true, plainOrganizer, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(setCampaignCallbacksEnabled(campaign.id, true, plainOrganizer, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(setCampaignPassword(campaign.id, "new-password-123", plainOrganizer, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    await expect(getCampaignForSettings(campaign.id, plainOrganizer, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    // Launch permission alone doesn't grant settings.
    await expect(renameCampaign(campaign.id, "New name", launchOrganizer, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });

    expect(await repository.findById(campaign.id)).toEqual(campaign);
    // ...but the same organizer can still read the campaign.
    await expect(getManagedCampaign(campaign.id, plainOrganizer, repository)).resolves.toEqual(campaign);
  });

  it("settings setters allow an organizer with phonebank_settings", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    await expect(getCampaignForSettings(campaign.id, settingsOrganizer, repository)).resolves.toMatchObject({
      id: campaign.id,
    });
    await renameCampaign(campaign.id, "Renamed", settingsOrganizer, repository);
    await setCampaignCallScript(campaign.id, "New script", settingsOrganizer, repository);
    await setCampaignCallbacksEnabled(campaign.id, true, settingsOrganizer, repository);

    expect(await repository.findById(campaign.id)).toMatchObject({
      name: "Renamed",
      callScript: "New script",
      callbacksEnabled: true,
    });
  });

  it("an org admin passes every permission check regardless of stored permissions", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    await renameCampaign(campaign.id, "Renamed", orgAdminWithNoStoredPermissions, repository);
    await setCampaignActive(campaign.id, false, orgAdminWithNoStoredPermissions, repository);

    expect(await repository.findById(campaign.id)).toMatchObject({ name: "Renamed", isActive: false });
  });

  it("setCampaignActive requires phonebank_launch", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    await expect(setCampaignActive(campaign.id, false, plainOrganizer, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    // Settings permission alone doesn't grant launch.
    await expect(setCampaignActive(campaign.id, false, settingsOrganizer, repository)).rejects.toMatchObject({
      code: "NOT_AUTHORIZED",
    });
    expect((await repository.findById(campaign.id))?.isActive).toBe(true);

    await setCampaignActive(campaign.id, false, launchOrganizer, repository);
    expect((await repository.findById(campaign.id))?.isActive).toBe(false);
    await setCampaignActive(campaign.id, true, launchOrganizer, repository);
    expect((await repository.findById(campaign.id))?.isActive).toBe(true);
  });

  it("setCampaignRequireRoster needs no permission, only membership in the campaign's organization", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    await setCampaignRequireRoster(campaign.id, true, plainOrganizer, repository);
    expect((await repository.findById(campaign.id))?.requireRoster).toBe(true);
    await setCampaignRequireRoster(campaign.id, false, plainOrganizer, repository);
    expect((await repository.findById(campaign.id))?.requireRoster).toBe(false);
  });

  it("setCampaignPrioritizeDonors toggles the flag", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    expect((await repository.findById(campaign.id))?.prioritizeDonors).toBe(false);
    await setCampaignPrioritizeDonors(campaign.id, true, settingsOrganizer, repository);
    expect((await repository.findById(campaign.id))?.prioritizeDonors).toBe(true);
    await setCampaignPrioritizeDonors(campaign.id, false, settingsOrganizer, repository);
    expect((await repository.findById(campaign.id))?.prioritizeDonors).toBe(false);
  });

  it("setCampaignDeprioritizeMembers toggles independently of donor priority", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    await setCampaignDeprioritizeMembers(campaign.id, true, settingsOrganizer, repository);
    const after = await repository.findById(campaign.id);
    expect(after?.deprioritizeMembers).toBe(true);
    expect(after?.prioritizeDonors).toBe(false);
  });

  it("renameCampaign trims and rejects a blank name", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    await renameCampaign(campaign.id, "  New Name  ", settingsOrganizer, repository);
    expect((await repository.findById(campaign.id))?.name).toBe("New Name");

    await expect(renameCampaign(campaign.id, "   ", settingsOrganizer, repository)).rejects.toMatchObject({
      code: "INVALID_NAME",
    });
  });
});

describe("setCampaignPassword", () => {
  it("rejects a password shorter than 8 characters", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    await expect(setCampaignPassword(campaign.id, "short", settingsOrganizer, repository)).rejects.toMatchObject({
      code: "PASSWORD_TOO_SHORT",
    });
  });

  it("rejects a password that collides with a different active campaign", async () => {
    const repository = new FakeCampaignRepository();
    await repository.seed("Other", "org-1", await hashPassword("shared-secret-2"));
    const campaign = await repository.seed("Spring Canvass", "org-1", "scrypt:cc:dd");

    await expect(
      setCampaignPassword(campaign.id, "shared-secret-2", settingsOrganizer, repository),
    ).rejects.toMatchObject({ code: "PASSWORD_NOT_UNIQUE" });
  });

  // Volunteer sign-in looks campaigns up by password alone, so passwords stay
  // unique across every organization, not just within one.
  it("rejects a password that collides with an active campaign in another organization", async () => {
    const repository = new FakeCampaignRepository();
    await repository.seed("Other org", "org-2", await hashPassword("shared-secret-3"));
    const campaign = await repository.seed("Spring Canvass", "org-1", "scrypt:cc:dd");

    await expect(
      setCampaignPassword(campaign.id, "shared-secret-3", settingsOrganizer, repository),
    ).rejects.toMatchObject({ code: "PASSWORD_NOT_UNIQUE" });
  });

  it("allows re-saving a campaign's own current password (excluded from the collision check)", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass", "org-1", await hashPassword("same-password-1"));

    await expect(
      setCampaignPassword(campaign.id, "same-password-1", settingsOrganizer, repository),
    ).resolves.toBeUndefined();
  });

  it("updates the password hash on success", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");

    await setCampaignPassword(campaign.id, "new-password-123", settingsOrganizer, repository);

    const stored = repository.passwordHashes.get(campaign.id);
    expect(stored).toMatch(/^scrypt:/);
    expect(stored).not.toBe("scrypt:aa:bb");
  });
});

describe("findCampaignIdForVolunteerPassword", () => {
  it("returns the id of the active campaign whose password matches", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");
    await repository.updatePasswordHash(campaign.id, await hashPassword("volunteer-password-1"));

    expect(await findCampaignIdForVolunteerPassword("volunteer-password-1", repository)).toBe(campaign.id);
  });

  it("returns null when no active campaign's password matches", async () => {
    const repository = new FakeCampaignRepository();
    const campaign = await repository.seed("Spring Canvass");
    await repository.updatePasswordHash(campaign.id, await hashPassword("volunteer-password-1"));

    expect(await findCampaignIdForVolunteerPassword("wrong-password", repository)).toBeNull();
  });
});
