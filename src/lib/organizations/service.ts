import { AdminServiceError } from "@/lib/admin-errors";
import type { StaffActor } from "@/lib/auth/actor";
import { slugify } from "@/lib/campaigns/domain";
import type { Organization } from "@/lib/organizations/domain";
import { encryptSecret } from "@/lib/organizations/secrets";

// What changing an organization's integrations writes. Secrets arrive here
// already encrypted; undefined leaves a column alone, null clears it.
export interface OrganizationSettingsPatch {
  qomonApiKeyEnc?: string | null;
  qomonBaseUrl?: string | null;
  twilioAccountSid?: string | null;
  twilioAuthTokenEnc?: string | null;
  twilioApiKeySid?: string | null;
  twilioApiKeySecretEnc?: string | null;
  twilioTwimlAppSid?: string | null;
  twilioPhoneNumber?: string | null;
}

export interface OrganizationAdminRepository {
  findById(id: string): Promise<Organization | null>;
  findBySlug(slug: string): Promise<Organization | null>;
  create(name: string, slug: string): Promise<Organization>;
  rename(id: string, name: string): Promise<void>;
  updateSettings(id: string, patch: OrganizationSettingsPatch): Promise<void>;
}

function assertSuperAdmin(actor: StaffActor, message: string) {
  if (!actor.isSuperAdmin) throw new AdminServiceError("NOT_AUTHORIZED", message);
}

async function findOrThrow(id: string, repository: OrganizationAdminRepository): Promise<Organization> {
  const organization = await repository.findById(id);
  if (!organization) throw new AdminServiceError("NOT_FOUND", "That organization could not be found.");
  return organization;
}

export async function createOrganization(
  input: { name: string },
  actor: StaffActor,
  repository: OrganizationAdminRepository,
): Promise<Organization> {
  assertSuperAdmin(actor, "Only a super admin can create organizations.");
  const name = input.name.trim();
  if (!name) throw new AdminServiceError("INVALID", "Enter an organization name.");

  // The slug is what scripts are given (import-contacts <org-slug> ...), so
  // it's derived once and kept unique rather than asked for.
  const base = slugify(name) || "organization";
  let slug = base;
  for (let suffix = 2; await repository.findBySlug(slug); suffix++) slug = `${base}-${suffix}`;
  return repository.create(name, slug);
}

// A super admin can rename any organization; an org admin their own.
export async function renameOrganization(
  orgId: string,
  name: string,
  actor: StaffActor,
  repository: OrganizationAdminRepository,
): Promise<void> {
  if (!actor.isSuperAdmin && !(actor.orgId === orgId && actor.role === "org_admin")) {
    throw new AdminServiceError("NOT_AUTHORIZED", "Only an org admin can rename the organization.");
  }
  await findOrThrow(orgId, repository);
  const trimmed = name.trim();
  if (!trimmed) throw new AdminServiceError("INVALID", "Enter an organization name.");
  await repository.rename(orgId, trimmed);
}

// What the integrations form sends. For each field: left out means leave it
// as it is, an empty string or null means clear it, anything else sets it.
// Secrets are never sent back to the browser, so a blank secret field in the
// form simply isn't included.
export interface IntegrationsInput {
  qomonApiKey?: string | null;
  qomonBaseUrl?: string | null;
  twilioAccountSid?: string | null;
  twilioAuthToken?: string | null;
  twilioApiKeySid?: string | null;
  twilioApiKeySecret?: string | null;
  twilioTwimlAppSid?: string | null;
  twilioPhoneNumber?: string | null;
}

const FORMATS: Partial<Record<keyof IntegrationsInput, { pattern: RegExp; message: string }>> = {
  qomonBaseUrl: { pattern: /^https:\/\/[^\s]+$/, message: "The Qomon base URL must start with https://." },
  twilioAccountSid: { pattern: /^AC[0-9a-f]{32}$/, message: "A Twilio Account SID looks like AC followed by 32 characters." },
  twilioApiKeySid: { pattern: /^SK[0-9a-f]{32}$/, message: "A Twilio API Key SID looks like SK followed by 32 characters." },
  twilioTwimlAppSid: { pattern: /^AP[0-9a-f]{32}$/, message: "A TwiML App SID looks like AP followed by 32 characters." },
  twilioPhoneNumber: { pattern: /^\+[1-9][0-9]{6,14}$/, message: "The phone number must be in E.164 format, like +16135550123." },
};

// Each organization's credentials are the platform owner's to set: they
// decide which Qomon account and which Twilio subaccount (and so whose bill)
// an organization's calls run through.
export async function updateOrganizationIntegrations(
  orgId: string,
  input: IntegrationsInput,
  actor: StaffActor,
  repository: OrganizationAdminRepository,
  encrypt: (plaintext: string) => string = (plaintext) => encryptSecret(plaintext),
): Promise<void> {
  assertSuperAdmin(actor, "Only a super admin can change an organization's integrations.");
  await findOrThrow(orgId, repository);

  const value = (field: keyof IntegrationsInput): string | null | undefined => {
    const raw = input[field];
    if (raw === undefined) return undefined;
    const trimmed = raw === null ? "" : raw.trim();
    if (!trimmed) return null;
    const format = FORMATS[field];
    if (format && !format.pattern.test(trimmed)) throw new AdminServiceError("INVALID", format.message);
    return trimmed;
  };
  const secret = (field: keyof IntegrationsInput) => {
    const plain = value(field);
    return plain === undefined || plain === null ? plain : encrypt(plain);
  };

  const patch: OrganizationSettingsPatch = {
    qomonApiKeyEnc: secret("qomonApiKey"),
    qomonBaseUrl: value("qomonBaseUrl"),
    twilioAccountSid: value("twilioAccountSid"),
    twilioAuthTokenEnc: secret("twilioAuthToken"),
    twilioApiKeySid: value("twilioApiKeySid"),
    twilioApiKeySecretEnc: secret("twilioApiKeySecret"),
    twilioTwimlAppSid: value("twilioTwimlAppSid"),
    twilioPhoneNumber: value("twilioPhoneNumber"),
  };
  const changes = Object.fromEntries(
    Object.entries(patch).filter(([, change]) => change !== undefined),
  ) as OrganizationSettingsPatch;
  if (Object.keys(changes).length === 0) return;
  await repository.updateSettings(orgId, changes);
}
