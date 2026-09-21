import { existsSync, readFileSync } from "node:fs";

// Every script in this directory writes to a database with the service-role
// key, so which database it picked has to be impossible to get wrong by
// accident. Two things make that true:
//
//  1. The target is chosen by a flag, not by whatever happens to be exported.
//     No flag means .env.local; --prod is the only way to reach production.
//  2. The chosen file's values OVERRIDE anything already in process.env.
//     `node --env-file` does the opposite -- it leaves an inherited variable
//     alone -- so a NEXT_PUBLIC_SUPABASE_URL exported by the shell silently
//     wins and the script writes somewhere the operator never named.
//
// Every script also prints its target before touching anything, so the
// database being written to is visible in the terminal scrollback.

export const PROD_FLAG = "prod";
export const DEV_ENV_FILE = ".env.local";
export const PROD_ENV_FILE = ".env.production";

export interface ScriptTarget {
  envFile: string;
  isProd: boolean;
  supabaseUrl: string;
  serviceRoleKey: string;
  projectRef: string;
}

// Deliberately small: KEY=VALUE, optional `export `, # comments, and
// surrounding quotes. Values spanning multiple lines aren't supported, and
// none of the app's variables need them.
export function parseEnvFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const [, key, rawValue] = match;
    const quoted = rawValue.match(/^"(.*)"$/) || rawValue.match(/^'(.*)'$/);
    values[key] = quoted ? quoted[1] : rawValue.trim();
  }
  return values;
}

export function selectEnvFile(argv: string[]): { envFile: string; isProd: boolean } {
  const isProd = argv.includes(`--${PROD_FLAG}`);
  return { envFile: isProd ? PROD_ENV_FILE : DEV_ENV_FILE, isProd };
}

// Scripts read their positional arguments through this so that --prod (or any
// later flag) can sit anywhere in the command line without shifting them.
export function scriptArgs(argv: string[] = process.argv.slice(2)): string[] {
  return argv.filter((arg) => !arg.startsWith("--"));
}

// Scripts that take more than two values read them as named options instead
// of positional ones, so a long command stays readable and a missing middle
// argument can't silently shift the rest. Both `--flag value` and
// `--flag=value` work. Anything unrecognized is an error rather than a
// silently dropped argument: a typo like `--csvv` or an unquoted
// `--name Mike Party` should fail loudly, not create the wrong campaign.
export function namedArgs(
  argv: string[],
  valueFlags: readonly string[],
  booleanFlags: readonly string[] = [],
): Record<string, string> {
  // Switches take no value, so they're skipped here and read straight off
  // argv by whoever cares -- the same shape selectEnvFile() already uses for
  // --prod. Listing them still means a typo'd switch is rejected as unknown.
  const switches = new Set([PROD_FLAG, ...booleanFlags]);
  const values: Record<string, string> = {};

  const take = (flag: string, value: string) => {
    if (!valueFlags.includes(flag)) {
      throw new Error(`Unknown option --${flag}.`);
    }
    if (flag in values) {
      throw new Error(`--${flag} was given more than once.`);
    }
    if (!value) {
      throw new Error(`--${flag} needs a value.`);
    }
    values[flag] = value;
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      throw new Error(
        `Unexpected argument "${arg}" — every value must be passed with a named option (did you forget quotes?).`,
      );
    }
    // A switch must not consume the token after it: `--confirm --to x`
    // has to read "x" as the value of --to, not of --confirm.
    if (switches.has(arg.slice(2))) continue;

    const equals = arg.indexOf("=");
    if (equals !== -1) {
      take(arg.slice(2, equals), arg.slice(equals + 1));
      continue;
    }
    const flag = arg.slice(2);
    // A path may legitimately begin with a single dash; only `--` starts a flag.
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`--${flag} needs a value.`);
    }
    take(flag, next);
    i++;
  }

  return values;
}

export function projectRefFromUrl(url: string): string {
  return url.replace(/^https?:\/\//, "").split(".")[0];
}

export function applyEnvValues(
  values: Record<string, string>,
  env: Record<string, string | undefined> = process.env,
): void {
  for (const [key, value] of Object.entries(values)) {
    env[key] = value;
  }
}

export function resolveScriptEnv(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
): ScriptTarget {
  const { envFile, isProd } = selectEnvFile(argv);

  if (!existsSync(envFile)) {
    throw new Error(
      `${envFile} not found. Scripts read their Supabase credentials from that file, not from the shell.`,
    );
  }

  const values = parseEnvFile(readFileSync(envFile, "utf-8"));
  applyEnvValues(values, env);

  const supabaseUrl = values.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = values.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(`${envFile} is missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY.`);
  }

  return { envFile, isProd, supabaseUrl, serviceRoleKey, projectRef: projectRefFromUrl(supabaseUrl) };
}

// The one every script calls: resolve, announce, or exit with the reason.
export function loadScriptEnv(): ScriptTarget {
  let target: ScriptTarget;
  try {
    target = resolveScriptEnv();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }

  if (target.isProd) {
    console.warn(`!! PRODUCTION — ${target.envFile}, Supabase project ${target.projectRef}`);
  } else {
    console.log(`-> dev — ${target.envFile}, Supabase project ${target.projectRef}`);
  }
  return target;
}
