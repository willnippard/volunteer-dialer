import { describe, expect, it } from "vitest";
import { resolveTimezone } from "@/lib/contacts/timezone";

const province = (value: string | null) => ({ city: null, province: value });

describe("resolveTimezone", () => {
  it("resolves a two-letter province code", () => {
    expect(resolveTimezone(province("ON"))).toBe("America/Toronto");
    expect(resolveTimezone(province("BC"))).toBe("America/Vancouver");
    expect(resolveTimezone(province("SK"))).toBe("America/Regina");
  });

  it("resolves a full province name regardless of case", () => {
    expect(resolveTimezone(province("british columbia"))).toBe("America/Vancouver");
    expect(resolveTimezone(province("British Columbia"))).toBe("America/Vancouver");
    expect(resolveTimezone(province("NEWFOUNDLAND AND LABRADOR"))).toBe("America/St_Johns");
  });

  it("resolves a full province name with accents, ignoring them", () => {
    expect(resolveTimezone(province("Québec"))).toBe("America/Toronto");
    expect(resolveTimezone(province("Quebec"))).toBe("America/Toronto");
  });

  it("tolerates surrounding whitespace", () => {
    expect(resolveTimezone(province("  Alberta  "))).toBe("America/Edmonton");
  });

  it("returns null for an unrecognized province", () => {
    expect(resolveTimezone(province("California"))).toBeNull();
    expect(resolveTimezone(province("XX"))).toBeNull();
  });

  it("returns null for null or empty input", () => {
    expect(resolveTimezone(province(null))).toBeNull();
    expect(resolveTimezone(province(""))).toBeNull();
    expect(resolveTimezone(province("   "))).toBeNull();
    expect(resolveTimezone({ city: null, province: null })).toBeNull();
  });

  it("covers every Canadian province and territory", () => {
    const codes = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"];
    for (const code of codes) {
      expect(resolveTimezone(province(code))).not.toBeNull();
    }
  });

  describe("city exceptions", () => {
    it("overrides the province default for a city in a different zone", () => {
      // Northwestern Ontario keeps Central Time, unlike the rest of the province.
      expect(resolveTimezone({ city: "Kenora", province: "ON" })).toBe("America/Winnipeg");
      // The BC Peace observes Mountain Time and never shifts for DST.
      expect(resolveTimezone({ city: "Fort St. John", province: "BC" })).toBe("America/Dawson_Creek");
      // Lloydminster straddles the border and follows Alberta, DST included.
      expect(resolveTimezone({ city: "Lloydminster", province: "SK" })).toBe("America/Edmonton");
      // The Îles-de-la-Madeleine sit in Atlantic Time, not Eastern like the rest of Quebec.
      expect(resolveTimezone({ city: "Îles-de-la-Madeleine", province: "QC" })).toBe("America/Halifax");
      // Labrador runs on Atlantic Time while the island runs on Newfoundland Time.
      expect(resolveTimezone({ city: "Labrador City", province: "NL" })).toBe("America/Goose_Bay");
      // Western Nunavut is on Mountain Time, a two-hour gap from Iqaluit.
      expect(resolveTimezone({ city: "Cambridge Bay", province: "NU" })).toBe("America/Cambridge_Bay");
    });

    it("normalizes city case, accents, and whitespace like province names", () => {
      expect(resolveTimezone({ city: "KENORA", province: "Ontario" })).toBe("America/Winnipeg");
      expect(resolveTimezone({ city: "  fort st. john  ", province: "bc" })).toBe("America/Dawson_Creek");
      expect(resolveTimezone({ city: "Iles-de-la-Madeleine", province: "QC" })).toBe("America/Halifax");
    });

    it("keys exceptions by province so a name cannot leak across provinces", () => {
      expect(resolveTimezone({ city: "Cranbrook", province: "BC" })).toBe("America/Edmonton");
      expect(resolveTimezone({ city: "Cranbrook", province: "ON" })).toBe("America/Toronto");
    });

    it("falls back to the province default for a city with no exception", () => {
      expect(resolveTimezone({ city: "Kitchener", province: "ON" })).toBe("America/Toronto");
      expect(resolveTimezone({ city: "Thunder Bay", province: "ON" })).toBe("America/Toronto");
      expect(resolveTimezone({ city: "Vancouver", province: "BC" })).toBe("America/Vancouver");
    });

    it("returns null when the province is missing, even for a known city", () => {
      expect(resolveTimezone({ city: "Kenora", province: null })).toBeNull();
      expect(resolveTimezone({ city: "Kitchener", province: "" })).toBeNull();
    });

    it("resolves every city exception to a real IANA zone", () => {
      const cities: Array<{ city: string; province: string }> = [
        { city: "Kenora", province: "ON" },
        { city: "Atikokan", province: "ON" },
        { city: "Fort St. John", province: "BC" },
        { city: "Creston", province: "BC" },
        { city: "Blanc-Sablon", province: "QC" },
        { city: "Rankin Inlet", province: "NU" },
        { city: "Creighton", province: "SK" },
        { city: "Happy Valley-Goose Bay", province: "NL" },
      ];
      for (const location of cities) {
        const zone = resolveTimezone(location);
        expect(zone).not.toBeNull();
        expect(() =>
          new Intl.DateTimeFormat("en-CA", { timeZone: zone as string }).format(new Date()),
        ).not.toThrow();
      }
    });
  });
});
