import { describe, expect, it } from "vitest";
import { displayName, nameKey } from "@/lib/volunteers/name";

describe("displayName", () => {
  it("trims and collapses whitespace but keeps casing and accents", () => {
    expect(displayName("  Zoé   Tremblay\t")).toBe("Zoé Tremblay");
  });

  it("is empty for a name that was only whitespace", () => {
    expect(displayName("   ")).toBe("");
  });
});

describe("nameKey", () => {
  it("treats spacing, casing and accents as the same name", () => {
    expect(nameKey("  Zoé   TREMBLAY ")).toBe("zoe tremblay");
    expect(nameKey("zoe tremblay")).toBe(nameKey("Zoé Tremblay"));
  });

  it("strips accents from French names without dropping letters", () => {
    expect(nameKey("Hélène Côté-Gagné")).toBe("helene cote-gagne");
  });

  it("keeps punctuation that tells names apart", () => {
    expect(nameKey("Sam L.")).toBe("sam l.");
    expect(nameKey("Sam L.")).not.toBe(nameKey("Sam L"));
  });
});
