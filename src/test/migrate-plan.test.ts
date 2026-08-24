import { describe, expect, it } from "vitest";
import { planMigrations, sortMigrationFiles } from "../../scripts/lib/migrate-plan";

describe("sortMigrationFiles", () => {
  it("sorts timestamp-prefixed filenames chronologically", () => {
    expect(sortMigrationFiles(["20260819_b.sql", "20260818_a.sql"])).toEqual([
      "20260818_a.sql",
      "20260819_b.sql",
    ]);
  });
});

describe("planMigrations", () => {
  it("records every file as a baseline when history is missing but the schema already exists", () => {
    const plan = planMigrations({
      allFiles: ["a.sql", "b.sql"],
      appliedVersions: [],
      isFreshTrackingTable: true,
      hasExistingSchema: true,
    });
    expect(plan).toEqual({ baseline: ["a.sql", "b.sql"], toApply: [] });
  });

  it("applies every file from scratch when the database is genuinely empty", () => {
    const plan = planMigrations({
      allFiles: ["a.sql", "b.sql"],
      appliedVersions: [],
      isFreshTrackingTable: true,
      hasExistingSchema: false,
    });
    expect(plan).toEqual({ baseline: [], toApply: ["a.sql", "b.sql"] });
  });

  it("applies only the files missing from history on a normal run", () => {
    const plan = planMigrations({
      allFiles: ["a.sql", "b.sql", "c.sql"],
      appliedVersions: ["a.sql"],
      isFreshTrackingTable: false,
      hasExistingSchema: true,
    });
    expect(plan).toEqual({ baseline: [], toApply: ["b.sql", "c.sql"] });
  });

  it("applies nothing once every file is already recorded", () => {
    const plan = planMigrations({
      allFiles: ["a.sql", "b.sql"],
      appliedVersions: ["a.sql", "b.sql"],
      isFreshTrackingTable: false,
      hasExistingSchema: true,
    });
    expect(plan).toEqual({ baseline: [], toApply: [] });
  });
});
