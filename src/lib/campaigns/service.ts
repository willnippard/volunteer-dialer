import { hashPassword, verifyPassword } from "@/lib/auth/password";
import type { Campaign, CampaignOwner } from "@/lib/campaigns/domain";
import { slugify } from "@/lib/campaigns/domain";

export interface CampaignRepository {
  create(input: {
    name: string;
    slug: string;
    passwordHash: string;
    repeatContacts: boolean;
    syncToQomon: boolean;
    callbacksEnabled: boolean;
  }): Promise<Campaign>;
  findById(id: string): Promise<Campaign | null>;
  findBySlug(slug: string): Promise<Campaign | null>;
  listAll(): Promise<Campaign[]>;
  listForOwner(adminId: string): Promise<Campaign[]>;
  listOwners(campaignId: string): Promise<CampaignOwner[]>;
  isOwner(campaignId: string, adminId: string): Promise<boolean>;
  addOwner(campaignId: string, adminId: string): Promise<void>;
  removeOwner(campaignId: string, adminId: string): Promise<void>;
  updateName(campaignId: string, name: string): Promise<void>;
  updateCallScript(campaignId: string, callScript: string): Promise<void>;
  updatePrioritizeDonors(campaignId: string, prioritizeDonors: boolean): Promise<void>;
  updateDeprioritizeMembers(campaignId: string, deprioritizeMembers: boolean): Promise<void>;
  updateCallbacksEnabled(campaignId: string, callbacksEnabled: boolean): Promise<void>;
  updatePasswordHash(campaignId: string, passwordHash: string): Promise<void>;
  listActivePasswordHashes(): Promise<Array<{ campaignId: string; passwordHash: string }>>;
}

export interface AdminActor {
  id: string;
  isSuperAdmin: boolean;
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
  ownerAdminIds: string[];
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

export async function createCampaign(
  input: CreateCampaignInput,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<Campaign> {
  if (!actor.isSuperAdmin) {
    throw new CampaignServiceError("NOT_AUTHORIZED", "Only a super-admin can create campaigns.");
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
  const campaign = await repository.create({
    name,
    slug,
    passwordHash,
    repeatContacts: input.repeatContacts === true,
    syncToQomon: input.syncToQomon !== false,
    callbacksEnabled: input.callbacksEnabled === true,
  });
  for (const adminId of input.ownerAdminIds) {
    await repository.addOwner(campaign.id, adminId);
  }
  return campaign;
}

async function assertCanManage(
  campaignId: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<Campaign> {
  const campaign = await repository.findById(campaignId);
  if (!campaign) {
    throw new CampaignServiceError("CAMPAIGN_NOT_FOUND", "That campaign could not be found.");
  }
  if (actor.isSuperAdmin) return campaign;
  if (await repository.isOwner(campaignId, actor.id)) return campaign;
  throw new CampaignServiceError("NOT_AUTHORIZED", "You don't have access to this campaign.");
}

export async function getManagedCampaign(
  campaignId: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<Campaign> {
  return assertCanManage(campaignId, actor, repository);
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
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<Campaign[]> {
  return actor.isSuperAdmin ? repository.listAll() : repository.listForOwner(actor.id);
}

export async function listCampaignOwners(
  campaignId: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<CampaignOwner[]> {
  await assertCanManage(campaignId, actor, repository);
  return repository.listOwners(campaignId);
}

export async function renameCampaign(
  campaignId: string,
  name: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  const trimmed = name.trim();
  if (!trimmed) {
    throw new CampaignServiceError("INVALID_NAME", "Enter a campaign name.");
  }
  await repository.updateName(campaignId, trimmed);
}

export async function setCampaignCallScript(
  campaignId: string,
  callScript: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  await repository.updateCallScript(campaignId, callScript);
}

// Donor prioritisation is per campaign rather than global: a campaign that
// wants its queue reordered opts in, the rest keep plain random order.
export async function setCampaignPrioritizeDonors(
  campaignId: string,
  prioritizeDonors: boolean,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  await repository.updatePrioritizeDonors(campaignId, prioritizeDonors);
}

// Independent of donor prioritisation: a campaign may use either, both, or
// neither. Where both are on, donor priority is applied first.
export async function setCampaignDeprioritizeMembers(
  campaignId: string,
  deprioritizeMembers: boolean,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  await repository.updateDeprioritizeMembers(campaignId, deprioritizeMembers);
}

// An ordinary presentation setting, unlike syncToQomon: flipping it only
// changes which fields the feedback form offers, and callbacks already
// recorded stay recorded. Hence a toggle, where the other two have none.
export async function setCampaignCallbacksEnabled(
  campaignId: string,
  callbacksEnabled: boolean,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  await repository.updateCallbacksEnabled(campaignId, callbacksEnabled);
}

export async function setCampaignPassword(
  campaignId: string,
  newPassword: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  await assertCanManage(campaignId, actor, repository);
  assertPasswordUsable(newPassword);
  if (await hasPasswordCollision(newPassword, repository, campaignId)) {
    throw new CampaignServiceError(
      "PASSWORD_NOT_UNIQUE",
      "Another active campaign already uses that password. Choose a different one.",
    );
  }
  await repository.updatePasswordHash(campaignId, await hashPassword(newPassword));
}

export async function addCampaignOwner(
  campaignId: string,
  adminId: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  if (!actor.isSuperAdmin) {
    throw new CampaignServiceError("NOT_AUTHORIZED", "Only a super-admin can manage campaign owners.");
  }
  await assertCanManage(campaignId, actor, repository);
  await repository.addOwner(campaignId, adminId);
}

export async function removeCampaignOwner(
  campaignId: string,
  adminId: string,
  actor: AdminActor,
  repository: CampaignRepository,
): Promise<void> {
  if (!actor.isSuperAdmin) {
    throw new CampaignServiceError("NOT_AUTHORIZED", "Only a super-admin can manage campaign owners.");
  }
  await assertCanManage(campaignId, actor, repository);
  await repository.removeOwner(campaignId, adminId);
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
