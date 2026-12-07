import { normalizeStaffName } from "@/lib/auth/staff";
import type { OrgRole, PermissionSet } from "@/lib/organizations/domain";
import type { OrgMember, PeopleRepository } from "@/lib/organizations/people";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

interface MemberRow {
  staff_id: string;
  role: OrgRole;
  texting_access: boolean;
  texting_send: boolean;
  phonebank_settings: boolean;
  phonebank_launch: boolean;
  staff: { name: string; must_change_password: boolean; is_super_admin: boolean };
}

export class SupabasePeopleRepository implements PeopleRepository {
  private readonly admin = createAdminSupabaseClient();

  async listMembers(orgId: string): Promise<OrgMember[]> {
    const { data, error } = await this.admin
      .from("org_memberships")
      .select(
        "staff_id, role, texting_access, texting_send, phonebank_settings, phonebank_launch, staff:admins!inner(name, must_change_password, is_super_admin)",
      )
      .eq("org_id", orgId);
    if (error) throw error;
    return ((data || []) as unknown as MemberRow[])
      .map((row) => ({
        staffId: row.staff_id,
        name: row.staff.name,
        role: row.role,
        permissions: {
          texting_access: row.texting_access,
          texting_send: row.texting_send,
          phonebank_settings: row.phonebank_settings,
          phonebank_launch: row.phonebank_launch,
        },
        mustChangePassword: row.staff.must_change_password,
        isSuperAdmin: row.staff.is_super_admin,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async findStaffByName(name: string): Promise<{ id: string; name: string } | null> {
    const normalized = normalizeStaffName(name);
    if (!normalized) return null;
    const { data, error } = await this.admin
      .from("admins")
      .select("id, name")
      .eq("name_normalized", normalized)
      .maybeSingle();
    if (error) throw error;
    return (data as { id: string; name: string } | null) ?? null;
  }

  async createStaff(name: string, passwordHash: string): Promise<{ id: string; name: string }> {
    const { data, error } = await this.admin
      .from("admins")
      .insert({ name, password_hash: passwordHash, must_change_password: true })
      .select("id, name")
      .single();
    if (error || !data) throw error || new Error("Staff insert returned no record");
    return data as { id: string; name: string };
  }

  async findMembership(staffId: string, orgId: string): Promise<{ role: OrgRole } | null> {
    const { data, error } = await this.admin
      .from("org_memberships")
      .select("role")
      .eq("staff_id", staffId)
      .eq("org_id", orgId)
      .maybeSingle();
    if (error) throw error;
    return (data as { role: OrgRole } | null) ?? null;
  }

  async addMembership(staffId: string, orgId: string, role: OrgRole, permissions: PermissionSet): Promise<void> {
    const { error } = await this.admin
      .from("org_memberships")
      .insert({ staff_id: staffId, org_id: orgId, role, ...permissions });
    if (error) throw error;
  }

  async updateMembership(staffId: string, orgId: string, role: OrgRole, permissions: PermissionSet): Promise<void> {
    const { error } = await this.admin
      .from("org_memberships")
      .update({ role, ...permissions })
      .eq("staff_id", staffId)
      .eq("org_id", orgId);
    if (error) throw error;
  }

  async removeMembership(staffId: string, orgId: string): Promise<void> {
    const { error } = await this.admin
      .from("org_memberships")
      .delete()
      .eq("staff_id", staffId)
      .eq("org_id", orgId);
    if (error) throw error;
  }

  async countOrgAdmins(orgId: string): Promise<number> {
    const { count, error } = await this.admin
      .from("org_memberships")
      .select("staff_id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("role", "org_admin");
    if (error) throw error;
    return count ?? 0;
  }
}
