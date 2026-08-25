import en from "@/lib/i18n/dictionaries/en.json";

export type Locale = "en" | "fr";
export const DEFAULT_LOCALE: Locale = "en";

export type Dictionary = typeof en;

// fr.json doesn't exist yet (a follow-up phase) -- "fr" temporarily resolves
// to the English dictionary so the locale toggle is fully wired end-to-end
// before real translations land.
const dictionaries: Record<Locale, Dictionary> = {
  en,
  fr: en,
};

export function hasLocale(value: string): value is Locale {
  return value === "en" || value === "fr";
}

export function getDictionary(locale: Locale): Dictionary {
  return dictionaries[locale];
}
