import { hasPermission, type StaffActor } from "@/lib/auth/actor";
import {
  AuthorizationError,
  ForbiddenError,
  requireStaffSession,
  type StaffSession,
} from "@/lib/auth/session";
import { SupabaseStaffRepository, type StaffRepository } from "@/lib/auth/staff";
import { ALL_PERMISSIONS, type Permission } from "@/lib/organizations/domain";
import {
  SupabaseOrganizationRepository,
  type OrganizationRepository,
} from "@/lib/organizations/supabase-repository";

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
