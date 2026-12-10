"use server";

import { cookies } from "next/headers";
import { hasLocale, type Locale } from "@/lib/i18n/dictionaries";
import { LOCALE_COOKIE_MAX_AGE_SECONDS, localeCookieName } from "@/lib/i18n/locale";
import { getCookieDomain } from "@/lib/origins";

export async function setLocale(locale: Locale): Promise<void> {
  if (!hasLocale(locale)) return;
  const cookieStore = await cookies();
  cookieStore.set(localeCookieName(), locale, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE_SECONDS,
    domain: getCookieDomain(),
  });
}
