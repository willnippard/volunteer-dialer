import { createBrowserClient } from "@supabase/ssr";
import { getPublicConfig } from "@/lib/config";

export function createBrowserSupabaseClient() {
  const config = getPublicConfig();
  return createBrowserClient(config.supabaseUrl, config.supabasePublishableKey);
}
