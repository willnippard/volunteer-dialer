import { cookies } from "next/headers";
import { DEFAULT_LOCALE, hasLocale, type Locale } from "@/lib/i18n/dictionaries";
import { getCookieDomain } from "@/lib/origins";

const HOST_LOCALE_COOKIE_NAME = "dialer_locale";
export const LOCALE_COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export function localeCookieName(): string {
  return getCookieDomain() ? "suite_locale" : HOST_LOCALE_COOKIE_NAME;
}

export async function getLocale(): Promise<Locale> {
  const cookieStore = await cookies();
  const value = (cookieStore.get(localeCookieName()) ?? cookieStore.get(HOST_LOCALE_COOKIE_NAME))?.value;
  return value !== undefined && hasLocale(value) ? value : DEFAULT_LOCALE;
}
