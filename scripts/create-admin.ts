import { createClient } from "@supabase/supabase-js";
import { hashPassword } from "../src/lib/auth/password";
import { loadScriptEnv } from "./lib/script-env";

// Creates a staff account (or resets its password), optionally making it a
// super admin and/or adding it to an organization. Staff names are unique
// across the platform, since sign-in looks them up by name.
const USAGE = `Usage: npm run create-admin -- [--prod] "Full Name" "password" [--super] [--org <org-slug> --role org_admin|organizer]

  --super      can create organizations and work in any of them
  --org/--role adds the account to an organization (an organizer starts with no permissions;
               grant them from People in /admin)`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const values: Record<string, string> = {};
  let superAdmin = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--prod") continue;
    if (arg === "--super") {
      superAdmin = true;
      continue;
    }
    if (arg === "--org" || arg === "--role") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) fail(`${arg} needs a value.\n\n${USAGE}`);
      values[arg.slice(2)] = value;
      i++;
      continue;
    }
    if (arg.startsWith("--")) fail(`Unknown option ${arg}.\n\n${USAGE}`);
    positional.push(arg);
  }
  return { positional, values, superAdmin };
}

async function main() {
  const { positional, values, superAdmin } = parseArgs(process.argv.slice(2));
  const [name, password] = positional;
  if (!name || !password || positional.length > 2) fail(USAGE);
  if (Boolean(values.org) !== Boolean(values.role)) fail(`--org and --role go together.\n\n${USAGE}`);
  if (values.role && values.role !== "org_admin" && values.role !== "organizer") {
    fail(`--role must be org_admin or organizer.\n\n${USAGE}`);
  }

  const { supabaseUrl, serviceRoleKey } = loadScriptEnv();
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  let orgId: string | null = null;
  if (values.org) {
    const { data, error } = await admin.from("organizations").select("id").eq("slug", values.org).maybeSingle();
    if (error) fail(`Failed to look up organization "${values.org}": ${error.message}`);
    if (!data) fail(`No organization found with slug "${values.org}".`);
    orgId = data.id;
  }

  const trimmedName = name.trim();
  const passwordHash = await hashPassword(password);

  // Re-running this for a name that already exists resets that person's
  // password rather than erroring, since that's the realistic manual
  // workflow when someone forgets theirs. --super only ever grants.
  const { data: staff, error } = await admin
    .from("admins")
    .upsert(
      { name: trimmedName, password_hash: passwordHash, ...(superAdmin ? { is_super_admin: true } : {}) },
      { onConflict: "name_normalized" },
    )
    .select("id")
    .single();
  if (error || !staff) fail(`Failed to create the account: ${error?.message}`);

  if (orgId) {
    const { error: membershipError } = await admin
      .from("org_memberships")
      .upsert({ staff_id: staff.id, org_id: orgId, role: values.role }, { onConflict: "staff_id,org_id" });
    if (membershipError) fail(`Created "${trimmedName}", but adding them to ${values.org} failed: ${membershipError.message}`);
  }

  console.log(
    `"${trimmedName}" is ready${superAdmin ? " as a super admin" : ""}${orgId ? `, ${values.role} in ${values.org}` : ""}.`,
  );
}

void main();
