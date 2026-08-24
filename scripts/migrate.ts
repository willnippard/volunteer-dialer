import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";
import { loadScriptEnv, scriptArgs } from "./lib/script-env";
import { planMigrations, sortMigrationFiles, truncateAt } from "./lib/migrate-plan";

const MIGRATIONS_DIR = join("supabase", "migrations");

async function tableExists(client: Client, table: string): Promise<boolean> {
  const { rows } = await client.query(
    "select 1 from information_schema.tables where table_schema = 'public' and table_name = $1",
    [table],
  );
  return rows.length > 0;
}

async function main() {
  const { envFile } = loadScriptEnv();
  const dryRun = process.argv.includes("--dry-run");
  const [stopAtFile] = scriptArgs();

  const databaseUrl = process.env.SUPABASE_DB_URL;
  if (!databaseUrl) {
    console.error(
      `Missing SUPABASE_DB_URL in ${envFile}. Copy the URI connection string from ` +
        "Project Settings -> Database in the Supabase dashboard -- it's a direct " +
        "Postgres connection, separate from the API URL and service-role key above it.",
    );
    process.exit(1);
  }

  const allFiles = sortMigrationFiles(
    readdirSync(MIGRATIONS_DIR).filter((name) => name.endsWith(".sql")),
  );

  const client = new Client({ connectionString: databaseUrl, ssl: { rejectUnauthorized: false } });
  await client.connect();

  try {
    const isFreshTrackingTable = !(await tableExists(client, "schema_migrations"));
    await client.query(`
      create table if not exists public.schema_migrations (
        version text primary key,
        applied_at timestamptz not null default now()
      );
    `);

    const hasExistingSchema = await tableExists(client, "call_audit");

    const { rows: appliedRows } = await client.query<{ version: string }>(
      "select version from public.schema_migrations order by version",
    );

    const plan = planMigrations({
      allFiles,
      appliedVersions: appliedRows.map((row) => row.version),
      isFreshTrackingTable,
      hasExistingSchema,
    });

    if (plan.baseline.length > 0) {
      console.log(
        `No migration history found, but this database already has tables from earlier, ` +
          `manually-applied migrations. Recording ${plan.baseline.length} existing file(s) ` +
          "as an already-applied baseline without running them.",
      );
      for (const version of plan.baseline) {
        await client.query("insert into public.schema_migrations (version) values ($1)", [version]);
      }
    }

    if (plan.toApply.length === 0) {
      console.log("Already up to date.");
      return;
    }

    console.log(`${plan.toApply.length} pending migration(s):`);
    for (const version of plan.toApply) console.log(`  ${version}`);

    let toApply: string[];
    try {
      toApply = truncateAt(plan.toApply, stopAtFile);
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    }

    if (dryRun) {
      console.log("\n--dry-run: nothing applied.");
      return;
    }

    for (const version of toApply) {
      console.log(`\n-> applying ${version}`);
      const sql = readFileSync(join(MIGRATIONS_DIR, version), "utf-8");
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into public.schema_migrations (version) values ($1)", [version]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        console.error(`Failed applying ${version}:`, error instanceof Error ? error.message : error);
        process.exit(1);
      }
    }

    console.log(`\nApplied ${toApply.length} migration(s).`);
  } finally {
    await client.end();
  }
}

void main();
