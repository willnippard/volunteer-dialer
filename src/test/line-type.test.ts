import { describe, expect, it } from "vitest";
import {
  estimateCostUsd,
  groupByNumber,
  normalizeLineType,
  readLookup,
} from "../../scripts/lib/line-type";

describe("normalizeLineType", () => {
  it("maps the spellings NANP providers use for a cell phone", () => {
    for (const value of ["mobile", "Wireless", "CELL", "cellular"]) {
      expect(normalizeLineType(value)).toBe("mobile");
    }
  });

  it("maps the spellings for a landline, separators included", () => {
    for (const value of ["landline", "fixed line", "fixed_line", "fixed-line", "wireline"]) {
      expect(normalizeLineType(value)).toBe("landline");
    }
  });

  it("maps voip and toll-free", () => {
    expect(normalizeLineType("non-fixed voip")).toBe("voip");
    expect(normalizeLineType("toll free")).toBe("tollfree");
  });

  // The point of "unknown": a value we don't recognize must never be guessed
  // into mobile or landline, because the whole list gets called on the result.
  it("returns unknown rather than guessing at an unrecognized value", () => {
    expect(normalizeLineType("3")).toBe("unknown");
    expect(normalizeLineType("")).toBe("unknown");
    expect(normalizeLineType(null)).toBe("unknown");
    expect(normalizeLineType(undefined)).toBe("unknown");
  });
});

describe("readLookup", () => {
  it("prefers the port-corrected portability reading over the carrier block", () => {
    const result = readLookup({
      data: {
        portability: { line_type: "wireless", spid_carrier_name: "ROGERS" },
        carrier: { type: "landline", name: "BELL CANADA" },
      },
    });
    expect(result.lineType).toBe("mobile");
    expect(result.raw).toBe("wireless");
    expect(result.carrier).toBe("ROGERS");
  });

  it("falls back to carrier.type when portability carries no line type", () => {
    const result = readLookup({
      data: { portability: { line_type: null }, carrier: { type: "landline", name: "TELUS" } },
    });
    expect(result.lineType).toBe("landline");
    expect(result.raw).toBe("landline");
    expect(result.carrier).toBe("TELUS");
  });

  it("keeps the raw value when neither field is recognized, so it can be re-mapped later", () => {
    const result = readLookup({ data: { carrier: { type: "3", name: "SOME VOIP CO" } } });
    expect(result.lineType).toBe("unknown");
    expect(result.raw).toBe("3");
  });

  it("survives an empty or malformed response body", () => {
    expect(readLookup({}).lineType).toBe("unknown");
    expect(readLookup(null).lineType).toBe("unknown");
    expect(readLookup({ data: {} }).raw).toBeNull();
  });
});

describe("groupByNumber", () => {
  // Billing is per number, so two housemates sharing a landline must cost one
  // lookup, and both contact rows must still get the answer.
  it("collapses a shared number to one entry holding both contacts", () => {
    const groups = groupByNumber([
      { id: "a", phone_e164: "+15551234567" },
      { id: "b", phone_e164: "+15551234567" },
      { id: "c", phone_e164: "+15559876543" },
    ]);
    expect(groups.size).toBe(2);
    expect(groups.get("+15551234567")).toEqual(["a", "b"]);
    expect(groups.get("+15559876543")).toEqual(["c"]);
  });

  it("returns an empty map for no contacts", () => {
    expect(groupByNumber([]).size).toBe(0);
  });
});

describe("estimateCostUsd", () => {
  it("prices a full list at the published LRN rate", () => {
    expect(estimateCostUsd(12000)).toBe("$18.00");
    expect(estimateCostUsd(0)).toBe("$0.00");
  });
});
