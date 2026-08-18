import { createClient } from "@supabase/supabase-js";
import { getServerConfig } from "@/lib/config";

export function createAdminSupabaseClient() {
  const config = getServerConfig();
  return createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}
