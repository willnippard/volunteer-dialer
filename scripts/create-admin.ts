import { createClient } from "@supabase/supabase-js";
import { hashPassword } from "../src/lib/auth/password";
import { loadScriptEnv, scriptArgs } from "./lib/script-env";

async function main() {
  const [name, password] = scriptArgs();
  if (!name || !password) {
    console.error('Usage: npm run create-admin -- [--prod] "Full Name" "password"');
    process.exit(1);
  }

  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const trimmedName = name.trim();
  const passwordHash = await hashPassword(password);

  // Re-running this for a name that already exists resets that admin's
  // password rather than erroring, since that's the realistic manual
  // workflow when someone forgets theirs.
  const { error } = await admin
    .from("admins")
    .upsert({ name: trimmedName, password_hash: passwordHash }, { onConflict: "name_normalized" });

  if (error) {
    console.error(`Failed to create admin: ${error.message}`);
    process.exit(1);
  }

  console.log(`Admin "${trimmedName}" is ready.`);
}

void main();
