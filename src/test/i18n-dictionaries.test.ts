import { describe, expect, it } from "vitest";
import { DEFAULT_LOCALE, getDictionary, hasLocale } from "@/lib/i18n/dictionaries";

describe("dictionaries", () => {
  it("accepts en and fr as valid locales", () => {
    expect(hasLocale("en")).toBe(true);
    expect(hasLocale("fr")).toBe(true);
  });

  it("rejects anything else", () => {
    expect(hasLocale("de")).toBe(false);
    expect(hasLocale("")).toBe(false);
  });

  it("defaults to English", () => {
    expect(DEFAULT_LOCALE).toBe("en");
  });

  it("returns the English dictionary's content", () => {
    const dictionary = getDictionary("en");
    expect(dictionary.common.eyebrow).toBe("Campaign call desk");
    expect(dictionary.tutorial.steps).toHaveLength(4);
  });

  it("returns the French dictionary's content", () => {
    const dictionary = getDictionary("fr");
    expect(dictionary.common.eyebrow).toBe("Bureau d’appels de campagne");
    expect(dictionary.tutorial.steps).toHaveLength(4);
  });
});
