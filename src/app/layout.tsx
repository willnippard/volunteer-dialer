import "@fontsource-variable/archivo";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { GlobalNav } from "@/components/global-nav";
import { SourceFooter } from "@/components/source-footer";
import { getSession } from "@/lib/auth/session";
import { getDictionary } from "@/lib/i18n/dictionaries";
import { getLocale } from "@/lib/i18n/locale";
import "./globals.css";

export const metadata: Metadata = {
  title: "Campaign Call Desk",
  description: "A focused browser dialer for campaign volunteers.",
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // Missing/misconfigured auth env vars shouldn't take down every page just
  // to decide whether to show the admin nav link -- fall back to "no session"
  // and let each page's own session check surface the real problem.
  const [session, locale] = await Promise.all([getSession().catch(() => null), getLocale()]);
  const dictionary = getDictionary(locale);

  return (
    <html lang="en">
      <body>
        <GlobalNav
          session={session}
          locale={locale}
          signOutLabel={dictionary.common.signOutButton}
        />
        {children}
        <SourceFooter label={dictionary.common.sourceCode} />
      </body>
    </html>
  );
}
