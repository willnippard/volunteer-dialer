import { AuthorizationError, type Session } from "@/lib/auth/session";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export interface AdminRow {
  id: string;
  name: string;
  passwordHash: string;
  isSuperAdmin: boolean;
}

export interface AdminSummary {
  id: string;
  name: string;
}

export interface AdminActor {
  id: string;
  isSuperAdmin: boolean;
}

export async function findAdminByName(name: string): Promise<AdminRow | null> {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return null;

  const supabase = createAdminSupabaseClient();
  const { data, error } = await supabase
    .from("admins")
    .select("id, name, password_hash, is_super_admin")
    .eq("name_normalized", normalized)
    .maybeSingle();

  if (error) throw new Error(`Failed to look up admin: ${error.message}`);
  if (!data) return null;

  return {
    id: data.id,
    name: data.name,
    passwordHash: data.password_hash,
    isSuperAdmin: data.is_super_admin,
  };
}

export async function updateAdminPassword(id: string, passwordHash: string): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const { error } = await supabase.from("admins").update({ password_hash: passwordHash }).eq("id", id);
  if (error) throw new Error(`Failed to update admin password: ${error.message}`);
}

export async function updateAdminName(id: string, name: string): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const { error } = await supabase.from("admins").update({ name }).eq("id", id);
  if (error) throw new Error(`Failed to update admin name: ${error.message}`);
}

export async function listAdmins(): Promise<AdminSummary[]> {
  const supabase = createAdminSupabaseClient();
  const { data, error } = await supabase.from("admins").select("id, name").order("name");
  if (error) throw new Error(`Failed to list admins: ${error.message}`);
  return (data || []).map((row) => ({ id: row.id, name: row.name }));
}

export async function promoteToSuperAdmin(adminId: string): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const { error } = await supabase.from("admins").update({ is_super_admin: true }).eq("id", adminId);
  if (error) throw new Error(`Failed to promote admin: ${error.message}`);
}

// Every admin-scoped route/page needs the admin's real database id (not the
// session's random per-login sessionId) to check campaign ownership — this
// re-derives it the same way src/app/api/admin/password/route.ts already
// does, so that lookup isn't duplicated at every call site.
export async function resolveAdminActor(session: Session): Promise<AdminActor & { name: string }> {
  if (session.role !== "admin") throw new AuthorizationError();
  const admin = await findAdminByName(session.name);
  if (!admin) throw new AuthorizationError();
  return { id: admin.id, name: admin.name, isSuperAdmin: admin.isSuperAdmin };
}
