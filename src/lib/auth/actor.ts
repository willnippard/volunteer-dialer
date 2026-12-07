import type { OrgRole, Permission, PermissionSet } from "@/lib/organizations/domain";

// Who a staff member is acting as, in the organization their session is
// working in. Resolved fresh on every request from the database, not trusted
// from the cookie: removing someone from an organization, or a permission
// from them, takes effect on their next click rather than when their session
// expires.
export interface StaffActor {
  staffId: string;
  name: string;
  isSuperAdmin: boolean;
  mustChangePassword: boolean;
  orgId: string;
  role: OrgRole;
  // Effective permissions: an org admin (including a super admin acting in an
  // organization they aren't a member of) holds all of them.
  permissions: PermissionSet;
}

export function hasPermission(actor: StaffActor, permission: Permission): boolean {
  return actor.role === "org_admin" || actor.permissions[permission];
}
