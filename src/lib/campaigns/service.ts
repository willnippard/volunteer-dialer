import { hasPermission, type StaffActor } from "@/lib/auth/actor";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import type { Campaign } from "@/lib/campaigns/domain";
import { slugify } from "@/lib/campaigns/domain";
import type { Permission } from "@/lib/organizations/domain";

export interface CampaignRepository {
  create(input: {
    orgId: string;
    name: string;
    slug: string;
    passwordHash: string;
    repeatContacts: boolean;
    syncToQomon: boolean;
    callbacksEnabled: boolean;
  }): Promise<Campaign>;
  findById(id: string): Promise<Campaign | null>;
  findBySlug(slug: string): Promise<Campaign | null>;
  listByOrg(orgId: string): Promise<Campaign[]>;
  updateName(campaignId: string, name: string): Promise<void>;
  updateCallScript(campaignId: string, callScript: string): Promise<void>;
  updatePrioritizeDonors(campaignId: string, prioritizeDonors: boolean): Promise<void>;
  updateDeprioritizeMembers(campaignId: string, deprioritizeMembers: boolean): Promise<void>;
  updateCallbacksEnabled(campaignId: string, callbacksEnabled: boolean): Promise<void>;
  updateActive(campaignId: string, isActive: boolean): Promise<void>;
  updateRequireRoster(campaignId: string, requireRoster: boolean): Promise<void>;
  updatePasswordHash(campaignId: string, passwordHash: string): Promise<void>;
  listActivePasswordHashes(): Promise<Array<{ campaignId: string; passwordHash: string }>>;
}

export type CampaignServiceErrorCode =
  | "INVALID_NAME"
  | "PASSWORD_TOO_SHORT"
  | "PASSWORD_NOT_UNIQUE"
  | "CAMPAIGN_NOT_FOUND"
  | "NOT_AUTHORIZED";

export class CampaignServiceError extends Error {
  constructor(
    public readonly code: CampaignServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CampaignServiceError";
  }
}

const MIN_PASSWORD_LENGTH = 8;

async function hasPasswordCollision(
  password: string,
  repository: CampaignRepository,
  excludeCampaignId: string | null,
): Promise<boolean> {
  const hashes = await repository.listActivePasswordHashes();
  for (const entry of hashes) {
    if (entry.campaignId === excludeCampaignId) continue;
    if (await verifyPassword(password, entry.passwordHash)) return true;
  }
  return false;
}

function assertPasswordUsable(password: string) {
  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new CampaignServiceError(
      "PASSWORD_TOO_SHORT",
      `The volunteer password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }
}

export interface CreateCampaignInput {
  name: string;
  volunteerPassword: string;
  // Hands the same contacts out over and over instead of consuming them --
  // what makes a campaign safe to demo or test against.
  repeatContacts?: boolean;
  // Defaults to true: a campaign that says nothing reaches the real CRM.
  //
  // Neither of these has a setter alongside the ordering settings below, and
  // for the same reason: turning sync off on a live campaign would silently
  // strand its calls, and turning it on for a demo would push practice calls
  // into Qomon. Both are fixed when the campaign is created.
  syncToQomon?: boolean;
  // Unlike the two above, this one does have a setter: it only decides which
  // fields the feedback form offers, and flipping it loses nothing.
  callbacksEnabled?: boolean;
}

// Created in the actor's current organization. Org admins (and super admins)
// create campaigns; organizers run them.
export async function createCampaign(
  input: CreateCampaignInput,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<Campaign> {
  if (actor.role !== "org_admin") {
    throw new CampaignServiceError("NOT_AUTHORIZED", "Only an org admin can create campaigns.");
  }
  const name = input.name.trim();
  if (!name) {
    throw new CampaignServiceError("INVALID_NAME", "Enter a campaign name.");
  }
  assertPasswordUsable(input.volunteerPassword);
  if (await hasPasswordCollision(input.volunteerPassword, repository, null)) {
    throw new CampaignServiceError(
      "PASSWORD_NOT_UNIQUE",
      "Another active campaign already uses that password. Choose a different one.",
    );
  }

  const baseSlug = slugify(name) || "campaign";
  let slug = baseSlug;
  let suffix = 2;
  while (await repository.findBySlug(slug)) {
    slug = `${baseSlug}-${suffix}`;
    suffix += 1;
  }

  const passwordHash = await hashPassword(input.volunteerPassword);
  return repository.create({
    orgId: actor.orgId,
    name,
    slug,
    passwordHash,
    repeatContacts: input.repeatContacts === true,
    syncToQomon: input.syncToQomon !== false,
    callbacksEnabled: input.callbacksEnabled === true,
  });
}

const PERMISSION_MESSAGES: Partial<Record<Permission, string>> = {
  phonebank_settings: "Changing a phone bank's settings needs the phone bank settings permission.",
  phonebank_launch: "Opening or closing a phone bank needs the phone bank launch permission.",
};

// Every staff member of an organization can see its campaigns; changing one
// may need a permission. A campaign in another organization reads exactly
// like one that doesn't exist, so ids can't be probed across organizations.
async function assertCanManage(
  campaignId: string,
  actor: StaffActor,
  repository: CampaignRepository,
  permission?: Permission,
): Promise<Campaign> {
  const campaign = await repository.findById(campaignId);
  if (!campaign || campaign.orgId !== actor.orgId) {
    throw new CampaignServiceError("CAMPAIGN_NOT_FOUND", "That campaign could not be found.");
  }
  if (permission && !hasPermission(actor, permission)) {
    throw new CampaignServiceError(
      "NOT_AUTHORIZED",
      PERMISSION_MESSAGES[permission] ?? "You don't have permission to do that.",
    );
  }
  return campaign;
}

export async function getManagedCampaign(
  campaignId: string,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<Campaign> {
  return assertCanManage(campaignId, actor, repository);
}

// For changes outside this service that still count as editing the phone
// bank, like uploading its voicemail.
export async function getCampaignForSettings(
  campaignId: string,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<Campaign> {
  return assertCanManage(campaignId, actor, repository, "phonebank_settings");
}

// Unlike getManagedCampaign, this performs no access check — it's for
// volunteer-facing pages, which trust the campaign id already verified and
// signed into the caller's session token rather than an admin's ownership.
export async function getCampaignOrThrow(
  campaignId: string,
  repository: CampaignRepository,
): Promise<Campaign> {
  const campaign = await repository.findById(campaignId);
  if (!campaign) {
    throw new CampaignServiceError("CAMPAIGN_NOT_FOUND", "That campaign could not be found.");
  }
  return campaign;
}

export async function listAccessibleCampaigns(
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<Campaign[]> {
  return repository.listByOrg(actor.orgId);
}

export async function renameCampaign(
  campaignId: string,
  name: string,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository, "phonebank_settings");
  const trimmed = name.trim();
  if (!trimmed) {
    throw new CampaignServiceError("INVALID_NAME", "Enter a campaign name.");
  }
  await repository.updateName(campaignId, trimmed);
}

export async function setCampaignCallScript(
  campaignId: string,
  callScript: string,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository, "phonebank_settings");
  await repository.updateCallScript(campaignId, callScript);
}

// Donor prioritisation is per campaign rather than global: a campaign that
// wants its queue reordered opts in, the rest keep plain random order.
export async function setCampaignPrioritizeDonors(
  campaignId: string,
  prioritizeDonors: boolean,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository, "phonebank_settings");
  await repository.updatePrioritizeDonors(campaignId, prioritizeDonors);
}

// Independent of donor prioritisation: a campaign may use either, both, or
// neither. Where both are on, donor priority is applied first.
export async function setCampaignDeprioritizeMembers(
  campaignId: string,
  deprioritizeMembers: boolean,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository, "phonebank_settings");
  await repository.updateDeprioritizeMembers(campaignId, deprioritizeMembers);
}

// An ordinary presentation setting, unlike syncToQomon: flipping it only
// changes which fields the feedback form offers, and callbacks already
// recorded stay recorded. Hence a toggle, where the other two have none.
export async function setCampaignCallbacksEnabled(
  campaignId: string,
  callbacksEnabled: boolean,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository, "phonebank_settings");
  await repository.updateCallbacksEnabled(campaignId, callbacksEnabled);
}

export async function setCampaignPassword(
  campaignId: string,
  newPassword: string,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository, "phonebank_settings");
  assertPasswordUsable(newPassword);
  if (await hasPasswordCollision(newPassword, repository, campaignId)) {
    throw new CampaignServiceError(
      "PASSWORD_NOT_UNIQUE",
      "Another active campaign already uses that password. Choose a different one.",
    );
  }
  await repository.updatePasswordHash(campaignId, await hashPassword(newPassword));
}

// Opening a campaign lets its volunteers sign in and call; closing it stops
// them on their next request. Separate from the settings permission because
// it's the moment a phone bank goes live.
export async function setCampaignActive(
  campaignId: string,
  isActive: boolean,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository, "phonebank_launch");
  await repository.updateActive(campaignId, isActive);
}

// Who may sign in is an organizer's call, like the roster itself, so it needs
// no particular permission.
export async function setCampaignRequireRoster(
  campaignId: string,
  requireRoster: boolean,
  actor: StaffActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  await repository.updateRequireRoster(campaignId, requireRoster);
}

export async function findCampaignIdForVolunteerPassword(
  password: string,
  repository: CampaignRepository,
): Promise<string | null> {
  const hashes = await repository.listActivePasswordHashes();
  for (const entry of hashes) {
    if (await verifyPassword(password, entry.passwordHash)) {
      return entry.campaignId;
    }
  }
  return null;
}
