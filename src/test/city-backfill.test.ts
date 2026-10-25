import { describe, expect, it } from "vitest";
import {
  backfillCities,
  buildCityMap,
  DEFAULT_THRESHOLDS,
  fsaOf,
  isRuralFsa,
  normalizePostalCode,
  resolveCity,
  type AddressRow,
} from "../../scripts/lib/city-backfill";

function row(qomonId: string, postalCode: string, city: string | null = null): AddressRow {
  return { qomonId, postalCode, city };
}

describe("normalizePostalCode", () => {
  // Every one of these spellings appears in a real Qomon export.
  it("folds the spacing and case variants exports actually contain", () => {
    for (const raw of ["N2K 3B9", "n2k3b9", "N2K3B9 ", " n2k 3b9"]) {
      expect(normalizePostalCode(raw)).toBe("N2K3B9");
    }
  });

  it("rejects anything that isn't a Canadian postal code", () => {
    for (const raw of ["", "  ", "12345", "N2K3B", "N2K3B99", "90210", "SW1A 1AA"]) {
      expect(normalizePostalCode(raw)).toBeNull();
    }
    expect(normalizePostalCode(null)).toBeNull();
    expect(normalizePostalCode(undefined)).toBeNull();
  });
});

describe("fsaOf / isRuralFsa", () => {
  it("takes the FSA from the normalized code", () => {
    expect(fsaOf("N2K3B9")).toBe("N2K");
  });

  // A 0 in the second position is Canada Post's rural marker; those FSAs cover
  // several communities, so the output has to be able to flag them.
  it("identifies rural FSAs by the zero in the second position", () => {
    expect(isRuralFsa("N0B2M0")).toBe(true);
    expect(isRuralFsa("N2K3B9")).toBe(false);
  });
});

describe("buildCityMap", () => {
  it("only learns from rows that have both a postal code and a city", () => {
    const map = buildCityMap([
      row("1", "N2K3B9", "Kitchener"),
      row("2", "N2K3B9", null),
      row("3", "not-a-code", "Kitchener"),
      row("4", "N2K3B9", "   "),
    ]);
    expect(map.byPostalCode.get("N2K3B9")?.total).toBe(1);
    expect(map.byFsa.get("N2K")?.total).toBe(1);
  });

  it("treats spelling variants as one city and keeps the commonest spelling", () => {
    const map = buildCityMap([
      row("1", "N2K3B9", "Kitchener"),
      row("2", "N2K1A1", "Kitchener"),
      row("3", "N2K1A2", "KITCHENER"),
      row("4", "N2K1A3", "kitchener "),
      row("5", "N2K1A4", "Kitchener"),
    ]);
    const winner = resolveCity(row("x", "N2K9Z9"), map);
    expect(winner).toMatchObject({ city: "Kitchener", method: "fsa", confidence: 1 });
  });
});

describe("resolveCity", () => {
  const reference = [
    row("1", "N2G3E4", "Kitchener"),
    row("2", "N2G3E4", "Kitchener"),
    row("3", "N2G1B9", "Kitchener"),
    row("4", "N2G4V3", "Kitchener"),
    row("5", "N2G4V4", "Kitchener"),
  ];

  it("prefers an exact postal code match over the FSA", () => {
    const map = buildCityMap([...reference, row("5", "N2G5X5", "Waterloo")]);
    expect(resolveCity(row("x", "N2G5X5"), map)).toMatchObject({
      city: "Waterloo",
      method: "postalcode",
    });
  });

  it("falls back to the FSA when the exact code is unknown", () => {
    const map = buildCityMap(reference);
    expect(resolveCity(row("x", "N2G9Z9"), map)).toMatchObject({
      city: "Kitchener",
      method: "fsa",
      samples: 5,
    });
  });

  // The guard that matters: a split FSA must not be resolved to its plurality
  // winner. Guessing "Kitchener" for someone in Waterloo is worse than a blank.
  it("refuses an FSA split across cities rather than picking the plurality", () => {
    const map = buildCityMap([
      row("1", "N2G1A1", "Kitchener"),
      row("2", "N2G1A2", "Kitchener"),
      row("3", "N2G1A3", "Waterloo"),
    ]);
    const result = resolveCity(row("x", "N2G9Z9"), map);
    expect(result).not.toHaveProperty("city");
    expect(result).toMatchObject({ reason: expect.stringContaining("split across cities") });
  });

  // Four neighbours agreeing is not enough: the holdout showed FSAs this thin
  // are where the wrong-municipality mistakes came from.
  it("refuses an FSA backed by too few contacts", () => {
    const map = buildCityMap([
      row("1", "N2G1A1", "Kitchener"),
      row("2", "N2G1A2", "Kitchener"),
      row("3", "N2G1A3", "Kitchener"),
      row("4", "N2G1A4", "Kitchener"),
    ]);
    expect(resolveCity(row("x", "N2G9Z9"), map)).not.toHaveProperty("city");
  });

  it("refuses a row with no usable postal code", () => {
    const map = buildCityMap(reference);
    expect(resolveCity(row("x", ""), map)).toMatchObject({ reason: "no usable postal code" });
  });

  it("says so when nothing in the account shares the FSA", () => {
    const map = buildCityMap(reference);
    expect(resolveCity(row("x", "V5X2A9"), map)).toMatchObject({
      reason: expect.stringContaining("V5X"),
    });
  });

  it("flags a rural fill so it can be reviewed separately", () => {
    const map = buildCityMap([
      row("1", "N0B2M0", "Baden"),
      row("2", "N0B2M1", "Baden"),
      row("3", "N0B2M2", "Baden"),
      row("4", "N0B2M3", "Baden"),
      row("5", "N0B2M4", "Baden"),
    ]);
    expect(resolveCity(row("x", "N0B2M9"), map)).toMatchObject({ rural: true, method: "fsa" });
  });
});

describe("backfillCities", () => {
  it("fills only the blanks and never rewrites a city that is already set", () => {
    const result = backfillCities([
      row("1", "N2G3E4", "Kitchener"),
      row("2", "N2G3E5", "Kitchener"),
      row("3", "N2G3E6", "Kitchener"),
      row("4", "N2G3E7", "Kitchener"),
      row("5", "N2G3E8", "Kitchener"),
      row("6", "N2G9Z9", null),
      row("7", "V5X2A9", null),
    ]);

    expect(result.referenceRows).toBe(5);
    expect(result.filled).toHaveLength(1);
    expect(result.filled[0]).toMatchObject({ qomonId: "6", city: "Kitchener" });
    expect(result.unresolved).toHaveLength(1);
    expect(result.unresolved[0].qomonId).toBe("7");
  });

  it("honours tightened thresholds", () => {
    const rows = [
      row("1", "N2G3E4", "Kitchener"),
      row("2", "N2G3E5", "Kitchener"),
      row("3", "N2G3E6", "Kitchener"),
      row("4", "N2G3E7", "Kitchener"),
      row("5", "N2G3E8", "Kitchener"),
      row("6", "N2G9Z9", null),
    ];
    expect(backfillCities(rows).filled).toHaveLength(1);
    expect(
      backfillCities(rows, { ...DEFAULT_THRESHOLDS, fsaMinSamples: 10 }).filled,
    ).toHaveLength(0);
  });
});
