import { describe, expect, it } from "vitest";
import { slugify } from "@/lib/campaigns/domain";

describe("slugify", () => {
  it("lowercases and hyphenates a plain name", () => {
    expect(slugify("Spring Canvass")).toBe("spring-canvass");
  });

  it("collapses runs of non-alphanumeric characters into one hyphen", () => {
    expect(slugify("Mike Morrice --- 2026!!")).toBe("mike-morrice-2026");
  });

  it("trims leading and trailing hyphens", () => {
    expect(slugify("  !!Spring Canvass!!  ")).toBe("spring-canvass");
  });

  it("returns an empty string for a name with no alphanumeric characters", () => {
    expect(slugify("!!!")).toBe("");
  });
});
