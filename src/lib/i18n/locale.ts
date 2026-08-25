import { cookies } from "next/headers";
import { DEFAULT_LOCALE, hasLocale, type Locale } from "@/lib/i18n/dictionaries";

export const LOCALE_COOKIE_NAME = "dialer_locale";
export const LOCALE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export async function getLocale(): Promise<Locale> {
  const cookieStore = await cookies();
  const value = cookieStore.get(LOCALE_COOKIE_NAME)?.value;
  return value !== undefined && hasLocale(value) ? value : DEFAULT_LOCALE;
}
