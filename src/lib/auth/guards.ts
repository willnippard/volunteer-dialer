import { hasPermission, type StaffActor } from "@/lib/auth/actor";
import {
  AuthorizationError,
  ForbiddenError,
  requireStaffSession,
  requireVolunteerSession,
  type StaffSession,
  type VolunteerSession,
} from "@/lib/auth/session";
import { SupabaseStaffRepository, type StaffRepository } from "@/lib/auth/staff";
import type { Campaign } from "@/lib/campaigns/domain";
import type { CampaignRepository } from "@/lib/campaigns/service";
import type { VolunteerRef } from "@/lib/contacts/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { ALL_PERMISSIONS, type Permission } from "@/lib/organizations/domain";
import {
  SupabaseOrganizationRepository,
  type OrganizationRepository,
} from "@/lib/organizations/supabase-repository";
import type { Volunteer } from "@/lib/volunteers/domain";
import type { VolunteerRepository } from "@/lib/volunteers/service";
import { SupabaseVolunteerRepository } from "@/lib/volunteers/supabase-repository";

export { hasPermission, type StaffActor };

const PERMISSION_LABELS: Record<Permission, string> = {
  texting_access: "texting access",
  texting_send: "texting send",
  phonebank_settings: "phone bank settings",
  phonebank_launch: "phone bank launch",
};

export function assertPermission(actor: StaffActor, permission: Permission): void {
  if (!hasPermission(actor, permission)) {
    throw new ForbiddenError(`This needs the ${PERMISSION_LABELS[permission]} permission.`);
  }
}

export function assertOrgAdmin(actor: StaffActor): void {
  if (actor.role !== "org_admin") {
    throw new ForbiddenError("Only an org admin can do that.");
  }
}

export function assertSuperAdmin(actor: StaffActor): void {
  if (!actor.isSuperAdmin) {
    throw new ForbiddenError("Only a super admin can do that.");
  }
}

export interface StaffGuardDeps {
  staff: StaffRepository;
  organizations: OrganizationRepository;
}

function defaultStaffDeps(): StaffGuardDeps {
  return { staff: new SupabaseStaffRepository(), organizations: new SupabaseOrganizationRepository() };
}

export async function resolveStaffActor(
  session: StaffSession,
  deps: StaffGuardDeps = defaultStaffDeps(),
): Promise<StaffActor> {
  const staff = await deps.staff.findById(session.staffId);
  if (!staff) throw new AuthorizationError("This account no longer exists.");

  const base = {
    staffId: staff.id,
    name: staff.name,
    isSuperAdmin: staff.isSuperAdmin,
    mustChangePassword: staff.mustChangePassword,
    orgId: session.orgId,
  };

  const membership = await deps.organizations.findMembership(staff.id, session.orgId);
  if (membership) {
    return {
      ...base,
      role: membership.role,
      permissions: membership.role === "org_admin" ? ALL_PERMISSIONS : membership.permissions,
    };
  }

  // A super admin can work in any organization, member or not.
  if (staff.isSuperAdmin && (await deps.organizations.findById(session.orgId))) {
    return { ...base, role: "org_admin", permissions: ALL_PERMISSIONS };
  }

  throw new AuthorizationError("You're no longer a member of this organization.");
}

export interface RequireStaffOptions {
  permission?: Permission;
  orgAdmin?: boolean;
  superAdmin?: boolean;
}

export async function requireStaff(
  options: RequireStaffOptions = {},
  deps?: StaffGuardDeps,
): Promise<StaffActor> {
  const actor = await resolveStaffActor(await requireStaffSession(), deps);
  if (options.superAdmin) assertSuperAdmin(actor);
  if (options.orgAdmin) assertOrgAdmin(actor);
  if (options.permission) assertPermission(actor, options.permission);
  return actor;
}

// A volunteer as they act on a campaign right now: the session, the volunteer
// it resolves to (following a merge), and the campaign, re-checked on every
// request so closing a campaign or taking someone off its roster stops them
// immediately.
export interface VolunteerContext {
  session: VolunteerSession;
  volunteer: Volunteer;
  campaign: Campaign;
}

export interface VolunteerGuardDeps {
  volunteers: VolunteerRepository;
  campaigns: CampaignRepository;
}

function defaultVolunteerDeps(): VolunteerGuardDeps {
  return { volunteers: new SupabaseVolunteerRepository(), campaigns: new SupabaseCampaignRepository() };
}

export async function resolveVolunteerContext(
  session: VolunteerSession,
  deps: VolunteerGuardDeps = defaultVolunteerDeps(),
): Promise<VolunteerContext> {
  const volunteer = await deps.volunteers.resolve(session.volunteerId);
  if (!volunteer || volunteer.orgId !== session.orgId) {
    throw new AuthorizationError("Sign in again to keep calling.");
  }

  const campaign = await deps.campaigns.findById(session.campaignId);
  if (!campaign || campaign.orgId !== session.orgId) {
    throw new AuthorizationError("Sign in again to keep calling.");
  }
  if (!campaign.isActive) {
    throw new AuthorizationError("This campaign is closed.");
  }
  if (campaign.requireRoster && !(await deps.volunteers.isOnRoster(campaign.id, volunteer.id))) {
    throw new AuthorizationError("You're not on this campaign's roster. Ask your organizer to add you.");
  }

  return { session, volunteer, campaign };
}

// What the contacts and calls services need to know about who's acting. The
// name is the volunteer's current display name, not whatever the cookie was
// issued with, so a merge shows up in new rows straight away.
export function volunteerRef(context: VolunteerContext): VolunteerRef {
  return {
    orgId: context.campaign.orgId,
    campaignId: context.campaign.id,
    volunteerId: context.volunteer.id,
    volunteerName: context.volunteer.displayName,
  };
}

// For starting new work -- the next contact, a new call: the campaign must be
// open and the volunteer on its roster if it keeps one.
export async function requireVolunteer(deps?: VolunteerGuardDeps): Promise<VolunteerContext> {
  return resolveVolunteerContext(await requireVolunteerSession(), deps);
}

// For finishing work already under way -- hanging up, the voicemail drop,
// skipping or logging the contact in hand. Closing a campaign mid-call
// shouldn't strand the call or lose its feedback, so this only confirms who
// the volunteer is (following a merge) and that they belong to the session's
// organization.
export async function requireVolunteerIdentity(
  volunteers: VolunteerRepository = new SupabaseVolunteerRepository(),
): Promise<{ session: VolunteerSession; ref: VolunteerRef }> {
  const session = await requireVolunteerSession();
  const volunteer = await volunteers.resolve(session.volunteerId);
  if (!volunteer || volunteer.orgId !== session.orgId) {
    throw new AuthorizationError("Sign in again to keep calling.");
  }
  return {
    session,
    ref: {
      orgId: session.orgId,
      campaignId: session.campaignId,
      volunteerId: volunteer.id,
      volunteerName: volunteer.displayName,
    },
  };
}
