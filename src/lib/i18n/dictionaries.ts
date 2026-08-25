import en from "@/lib/i18n/dictionaries/en.json";
import fr from "@/lib/i18n/dictionaries/fr.json";

export type Locale = "en" | "fr";
export const DEFAULT_LOCALE: Locale = "en";

export type Dictionary = typeof en;

const dictionaries: Record<Locale, Dictionary> = {
  en,
  fr,
};

export function hasLocale(value: string): value is Locale {
  return value === "en" || value === "fr";
}

export function getDictionary(locale: Locale): Dictionary {
  return dictionaries[locale];
}

const intlTags: Record<Locale, string> = {
  en: "en-CA",
  fr: "fr-CA",
};

export function toIntlLocale(locale: Locale): string {
  return intlTags[locale];
}
