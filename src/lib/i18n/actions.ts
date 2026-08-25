"use server";

import { cookies } from "next/headers";
import { hasLocale, type Locale } from "@/lib/i18n/dictionaries";
import { LOCALE_COOKIE_MAX_AGE_SECONDS, LOCALE_COOKIE_NAME } from "@/lib/i18n/locale";

export async function setLocale(locale: Locale): Promise<void> {
  if (!hasLocale(locale)) return;
  const cookieStore = await cookies();
  cookieStore.set(LOCALE_COOKIE_NAME, locale, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE_SECONDS,
  });
}
