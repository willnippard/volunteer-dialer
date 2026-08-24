import { createClient } from "@supabase/supabase-js";
import { hashPassword } from "../src/lib/auth/password";

async function main() {
  const [name, password] = process.argv.slice(2);
  if (!name || !password) {
    console.error('Usage: npm run create-admin -- "Full Name" "password"');
    process.exit(1);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in the environment.");
    process.exit(1);
  }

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
