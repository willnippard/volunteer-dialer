import { createClient } from "@supabase/supabase-js";
import { getSupabaseAdminConfig } from "@/lib/config";

export function createAdminSupabaseClient() {
  const config = getSupabaseAdminConfig();
  return createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
