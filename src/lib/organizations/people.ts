import { AdminServiceError } from "@/lib/admin-errors";
import type { StaffActor } from "@/lib/auth/actor";
import { hashPassword } from "@/lib/auth/password";
import { ALL_PERMISSIONS, NO_PERMISSIONS, type OrgRole, type PermissionSet } from "@/lib/organizations/domain";

// An organization's staff, as its org admins manage them.
export interface OrgMember {
  staffId: string;
  name: string;
  role: OrgRole;
  permissions: PermissionSet;
  mustChangePassword: boolean;
  isSuperAdmin: boolean;
}

export interface PeopleRepository {
  listMembers(orgId: string): Promise<OrgMember[]>;
  findStaffByName(name: string): Promise<{ id: string; name: string } | null>;
  // Created with must_change_password set: the temporary password is for one
  // sign-in only.
  createStaff(name: string, passwordHash: string): Promise<{ id: string; name: string }>;
  findMembership(staffId: string, orgId: string): Promise<{ role: OrgRole } | null>;
  addMembership(staffId: string, orgId: string, role: OrgRole, permissions: PermissionSet): Promise<void>;
  updateMembership(staffId: string, orgId: string, role: OrgRole, permissions: PermissionSet): Promise<void>;
  removeMembership(staffId: string, orgId: string): Promise<void>;
  countOrgAdmins(orgId: string): Promise<number>;
}

const MIN_PASSWORD_LENGTH = 8;

function assertOrgAdmin(actor: StaffActor) {
  if (actor.role !== "org_admin") {
    throw new AdminServiceError("NOT_AUTHORIZED", "Only an org admin can manage people.");
  }
}

function parseRole(role: unknown): OrgRole {
  if (role === "org_admin" || role === "organizer") return role;
  throw new AdminServiceError("INVALID", "Choose org admin or organizer.");
}

// An org admin holds every permission whatever is stored, so store all of
// them: demoting them later to organizer then starts from what they had,
// rather than from nothing, until someone unticks boxes.
function storedPermissions(role: OrgRole, permissions: Partial<PermissionSet> | undefined): PermissionSet {
  if (role === "org_admin") return ALL_PERMISSIONS;
  return { ...NO_PERMISSIONS, ...permissions };
}

export async function listPeople(actor: StaffActor, repository: PeopleRepository): Promise<OrgMember[]> {
  assertOrgAdmin(actor);
  return repository.listMembers(actor.orgId);
}

export interface NewStaffInput {
  name: string;
  temporaryPassword: string;
  role: unknown;
  permissions?: Partial<PermissionSet>;
}

export async function addNewStaff(
  input: NewStaffInput,
  actor: StaffActor,
  repository: PeopleRepository,
  hash: (password: string) => Promise<string> = hashPassword,
): Promise<OrgMember> {
  assertOrgAdmin(actor);
  const name = input.name.trim().replace(/\s+/g, " ");
  if (!name) throw new AdminServiceError("INVALID", "Enter their name.");
  if (input.temporaryPassword.length < MIN_PASSWORD_LENGTH) {
    throw new AdminServiceError(
      "INVALID",
      `The temporary password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
    );
  }
  const role = parseRole(input.role);

  // Staff names are unique across the platform, since sign-in looks them up
  // by name; someone in another organization may already have this one.
  if (await repository.findStaffByName(name)) {
    throw new AdminServiceError(
      "CONFLICT",
      "Someone already signs in with that name. Add them as an existing staff member, or use a fuller name.",
    );
  }

  const staff = await repository.createStaff(name, await hash(input.temporaryPassword));
  const permissions = storedPermissions(role, input.permissions);
  await repository.addMembership(staff.id, actor.orgId, role, permissions);
  return { staffId: staff.id, name: staff.name, role, permissions, mustChangePassword: true, isSuperAdmin: false };
}

export async function addExistingStaff(
  input: { name: string; role: unknown; permissions?: Partial<PermissionSet> },
  actor: StaffActor,
  repository: PeopleRepository,
): Promise<void> {
  assertOrgAdmin(actor);
  const role = parseRole(input.role);
  const staff = await repository.findStaffByName(input.name);
  if (!staff) throw new AdminServiceError("NOT_FOUND", "Nobody signs in with that name yet. Add them as someone new.");
  if (await repository.findMembership(staff.id, actor.orgId)) {
    throw new AdminServiceError("CONFLICT", `${staff.name} is already in this organization.`);
  }
  await repository.addMembership(staff.id, actor.orgId, role, storedPermissions(role, input.permissions));
}

// An organization always keeps at least one org admin, so nobody can lock
// everyone out of managing it (a super admin could still get in, but
// shouldn't have to).
async function assertNotLastOrgAdmin(staffId: string, actor: StaffActor, repository: PeopleRepository) {
  const membership = await repository.findMembership(staffId, actor.orgId);
  if (membership?.role === "org_admin" && (await repository.countOrgAdmins(actor.orgId)) <= 1) {
    throw new AdminServiceError("CONFLICT", "An organization needs at least one org admin. Make someone else one first.");
  }
}

export async function updateMember(
  staffId: string,
  input: { role: unknown; permissions?: Partial<PermissionSet> },
  actor: StaffActor,
  repository: PeopleRepository,
): Promise<void> {
  assertOrgAdmin(actor);
  const existing = await repository.findMembership(staffId, actor.orgId);
  if (!existing) throw new AdminServiceError("NOT_FOUND", "That person isn't in this organization.");
  const role = parseRole(input.role);
  if (existing.role === "org_admin" && role !== "org_admin") await assertNotLastOrgAdmin(staffId, actor, repository);
  await repository.updateMembership(staffId, actor.orgId, role, storedPermissions(role, input.permissions));
}

export async function removeMember(staffId: string, actor: StaffActor, repository: PeopleRepository): Promise<void> {
  assertOrgAdmin(actor);
  if (!(await repository.findMembership(staffId, actor.orgId))) {
    throw new AdminServiceError("NOT_FOUND", "That person isn't in this organization.");
  }
  await assertNotLastOrgAdmin(staffId, actor, repository);
  await repository.removeMembership(staffId, actor.orgId);
}
