import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export interface ApprovedUser {
  id: string;
  email: string;
}

export class AuthorizationError extends Error {
  constructor() {
    super("You are not authorized to use the call desk.");
    this.name = "AuthorizationError";
  }
}

export async function getApprovedUser(): Promise<ApprovedUser | null> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.auth.getUser();
  const email = data.user?.email?.trim().toLowerCase();

  if (error || !data.user || !email) return null;

  const admin = createAdminSupabaseClient();
  const { data: approval, error: approvalError } = await admin
    .from("approved_users")
    .select("email_normalized")
    .eq("email_normalized", email)
    .eq("active", true)
    .maybeSingle();

  if (approvalError || !approval) return null;
  return { id: data.user.id, email };
}

export async function requireApprovedUser(): Promise<ApprovedUser> {
  const user = await getApprovedUser();
  if (!user) throw new AuthorizationError();
  return user;
}
