import { describe, expect, it } from "vitest";
import {
  ATTENDEE_TAG_LABEL,
  countNoShows,
  isSearchable,
  buildSearchText,
  normalizeSearchQuery,
  validateWalkIn,
} from "@/lib/check-in/domain";

describe("ATTENDEE_TAG_LABEL", () => {
  it("is the tag the door crew stamps onto every attendee", () => {
    expect(ATTENDEE_TAG_LABEL).toBe("mike party attendee");
  });
});

describe("normalizeSearchQuery", () => {
  it("lowercases and collapses surrounding whitespace into tokens", () => {
    expect(normalizeSearchQuery("  Aislinn   Clancy ")).toEqual(["aislinn", "clancy"]);
  });

  it("splits hyphenated surnames so either half can be searched", () => {
    expect(normalizeSearchQuery("Hamelin-Schuilenburg")).toEqual(["hamelin", "schuilenburg"]);
  });

  it("splits on apostrophes", () => {
    expect(normalizeSearchQuery("O'Brien")).toEqual(["o", "brien"]);
  });

  it("strips accents so a French name is reachable from an English keyboard", () => {
    expect(normalizeSearchQuery("Éloïse")).toEqual(["eloise"]);
  });

  it("returns no tokens for blank input", () => {
    expect(normalizeSearchQuery("   ")).toEqual([]);
  });
});

describe("isSearchable", () => {
  it("rejects a single character so the door doesn't fetch the whole list", () => {
    expect(isSearchable("a")).toBe(false);
  });

  it("rejects blank input", () => {
    expect(isSearchable("  ")).toBe(false);
  });

  it("accepts two characters", () => {
    expect(isSearchable("cl")).toBe(true);
  });

  it("accepts two single-letter initials", () => {
    expect(isSearchable("a c")).toBe(true);
  });
});

describe("countNoShows", () => {
  it("counts registrants who never checked in", () => {
    expect(countNoShows([1, 2, 3], [1])).toBe(2);
  });

  it("ignores walk-ins who were never on the registrant list", () => {
    expect(countNoShows([1], [1, 99])).toBe(0);
  });

  it("is zero when nobody registered", () => {
    expect(countNoShows([], [99])).toBe(0);
  });
});

describe("validateWalkIn", () => {
  it("accepts a name with a mobile and normalizes it to E.164", () => {
    const result = validateWalkIn({
      firstName: " Avalon ",
      lastName: " Nicholls ",
      email: "",
      mobile: "(613) 555-0102",
      notes: "",
    });

    expect(result).toEqual({
      ok: true,
      value: {
        firstName: "Avalon",
        lastName: "Nicholls",
        email: null,
        mobileE164: "+16135550102",
        notes: null,
      },
    });
  });

  it("accepts a name with only an email, lowercased and trimmed", () => {
    const result = validateWalkIn({
      firstName: "Duncan",
      lastName: "Clemens",
      email: "  Duncan.Clemens@Gmail.com ",
      mobile: "",
      notes: "  Brought two friends.  ",
    });

    expect(result).toEqual({
      ok: true,
      value: {
        firstName: "Duncan",
        lastName: "Clemens",
        email: "duncan.clemens@gmail.com",
        mobileE164: null,
        notes: "Brought two friends.",
      },
    });
  });

  it("rejects a blank first name", () => {
    expect(validateWalkIn({ firstName: " ", lastName: "Clemens", email: "", mobile: "6135550102", notes: "" })).toEqual(
      { ok: false, error: "Enter a first name." },
    );
  });

  it("rejects a blank last name", () => {
    expect(validateWalkIn({ firstName: "Duncan", lastName: " ", email: "", mobile: "6135550102", notes: "" })).toEqual(
      { ok: false, error: "Enter a last name." },
    );
  });

  it("rejects a walk-in with no way to reach them, since Qomon needs one later", () => {
    expect(validateWalkIn({ firstName: "Duncan", lastName: "Clemens", email: "", mobile: "", notes: "" })).toEqual({
      ok: false,
      error: "Enter a mobile number or an email.",
    });
  });

  it("rejects an unusable phone number rather than storing it raw", () => {
    expect(
      validateWalkIn({ firstName: "Duncan", lastName: "Clemens", email: "", mobile: "555", notes: "" }),
    ).toEqual({ ok: false, error: "Enter a valid Canadian phone number." });
  });
});

describe("buildSearchText", () => {
  it("space-pads the folded tokens so the SQL prefix pattern can reach the first word", () => {
    expect(buildSearchText("Avalon", "Nicholls")).toBe(" avalon nicholls ");
  });

  it("folds accents and splits a hyphenated surname into separate searchable words", () => {
    expect(buildSearchText("Éloïse", "Hamelin-Schuilenburg")).toBe(
      " eloise hamelin schuilenburg ",
    );
  });
});
