import { createAdminSupabaseClient } from "@/lib/supabase/admin";

// Staff are the people who sign in with their own name and password: org
// admins, organizers, and super admins. They live in the admins table (the
// name predates organizations). Names are unique across the platform because
// sign-in looks staff up by name.

export interface StaffMember {
  id: string;
  name: string;
  passwordHash: string;
  isSuperAdmin: boolean;
  mustChangePassword: boolean;
}

export interface StaffRepository {
  findByName(name: string): Promise<StaffMember | null>;
  findById(id: string): Promise<StaffMember | null>;
  updatePassword(id: string, passwordHash: string): Promise<void>;
  updateName(id: string, name: string): Promise<void>;
}

interface StaffRow {
  id: string;
  name: string;
  password_hash: string;
  is_super_admin: boolean;
  must_change_password: boolean;
}

const STAFF_COLUMNS = "id, name, password_hash, is_super_admin, must_change_password";

function toStaffMember(row: StaffRow): StaffMember {
  return {
    id: row.id,
    name: row.name,
    passwordHash: row.password_hash,
    isSuperAdmin: row.is_super_admin,
    mustChangePassword: row.must_change_password,
  };
}

// Matches the admins.name_normalized generated column: lower(btrim(name)).
export function normalizeStaffName(name: string): string {
  return name.trim().toLowerCase();
}

export class SupabaseStaffRepository implements StaffRepository {
  private readonly admin = createAdminSupabaseClient();

  async findByName(name: string): Promise<StaffMember | null> {
    const normalized = normalizeStaffName(name);
    if (!normalized) return null;
    const { data, error } = await this.admin
      .from("admins")
      .select(STAFF_COLUMNS)
      .eq("name_normalized", normalized)
      .maybeSingle();
    if (error) throw new Error(`Failed to look up staff: ${error.message}`);
    return data ? toStaffMember(data as StaffRow) : null;
  }

  async findById(id: string): Promise<StaffMember | null> {
    const { data, error } = await this.admin.from("admins").select(STAFF_COLUMNS).eq("id", id).maybeSingle();
    if (error) throw new Error(`Failed to look up staff: ${error.message}`);
    return data ? toStaffMember(data as StaffRow) : null;
  }

  // Changing your own password also clears the "change it on first sign-in"
  // flag set when an org admin created the account.
  async updatePassword(id: string, passwordHash: string): Promise<void> {
    const { error } = await this.admin
      .from("admins")
      .update({ password_hash: passwordHash, must_change_password: false })
      .eq("id", id);
    if (error) throw new Error(`Failed to update password: ${error.message}`);
  }

  async updateName(id: string, name: string): Promise<void> {
    const { error } = await this.admin.from("admins").update({ name }).eq("id", id);
    if (error) throw new Error(`Failed to update name: ${error.message}`);
  }
}
