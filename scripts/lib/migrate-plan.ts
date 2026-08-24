// Pure planning logic for scripts/migrate.ts, split out so it's testable
// without a real Postgres connection.

export function sortMigrationFiles(filenames: string[]): string[] {
  return [...filenames].sort();
}

export interface MigrationPlan {
  // Files to record as already applied without executing them.
  baseline: string[];
  // Files to execute, in order.
  toApply: string[];
}

export interface PlanMigrationsInput {
  allFiles: string[];
  appliedVersions: string[];
  // True when the schema_migrations tracking table didn't exist before this run.
  isFreshTrackingTable: boolean;
  // True when tables from earlier, manually-applied migrations are already present.
  hasExistingSchema: boolean;
}

// Some migrations (see the campaigns cutover in the README) have to ship in
// the same maintenance window as matching application code, with a manual
// backfill and verification step before the next migration is safe to run.
// Naming a stop-at file lets an operator apply only up through it.
export function truncateAt(files: string[], stopAt: string | undefined): string[] {
  if (!stopAt) return files;
  const index = files.indexOf(stopAt);
  if (index === -1) {
    throw new Error(`${stopAt} is not a pending migration.`);
  }
  return files.slice(0, index + 1);
}

// A tracking table that's fresh but finds an already-populated schema means
// this database was migrated by hand before this script existed (true for
// every environment as of the campaigns cutover). Recording the current file
// set as a baseline avoids re-running SQL that already ran; a fresh table
// over a genuinely empty database just means "run everything from scratch."
export function planMigrations(input: PlanMigrationsInput): MigrationPlan {
  const { allFiles, appliedVersions, isFreshTrackingTable, hasExistingSchema } = input;

  if (isFreshTrackingTable && hasExistingSchema) {
    return { baseline: allFiles, toApply: [] };
  }

  const applied = new Set(appliedVersions);
  return { baseline: [], toApply: allFiles.filter((file) => !applied.has(file)) };
}
