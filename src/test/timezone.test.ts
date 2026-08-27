import { describe, expect, it } from "vitest";
import { resolveTimezone } from "@/lib/contacts/timezone";

describe("resolveTimezone", () => {
  it("resolves a two-letter province code", () => {
    expect(resolveTimezone("ON")).toBe("America/Toronto");
    expect(resolveTimezone("BC")).toBe("America/Vancouver");
    expect(resolveTimezone("SK")).toBe("America/Regina");
  });

  it("resolves a full province name regardless of case", () => {
    expect(resolveTimezone("british columbia")).toBe("America/Vancouver");
    expect(resolveTimezone("British Columbia")).toBe("America/Vancouver");
    expect(resolveTimezone("NEWFOUNDLAND AND LABRADOR")).toBe("America/St_Johns");
  });

  it("resolves a full province name with accents, ignoring them", () => {
    expect(resolveTimezone("Québec")).toBe("America/Toronto");
    expect(resolveTimezone("Quebec")).toBe("America/Toronto");
  });

  it("tolerates surrounding whitespace", () => {
    expect(resolveTimezone("  Alberta  ")).toBe("America/Edmonton");
  });

  it("returns null for an unrecognized province", () => {
    expect(resolveTimezone("California")).toBeNull();
    expect(resolveTimezone("XX")).toBeNull();
  });

  it("returns null for null or empty input", () => {
    expect(resolveTimezone(null)).toBeNull();
    expect(resolveTimezone("")).toBeNull();
    expect(resolveTimezone("   ")).toBeNull();
  });

  it("covers every Canadian province and territory", () => {
    const codes = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"];
    for (const code of codes) {
      expect(resolveTimezone(code)).not.toBeNull();
    }
  });
});
