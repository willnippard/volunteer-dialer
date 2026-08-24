import "@fontsource-variable/archivo";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { GlobalNav } from "@/components/global-nav";
import { getSession } from "@/lib/auth/session";
import "./globals.css";

export const metadata: Metadata = {
  title: "Campaign Call Desk",
  description: "A focused browser dialer for campaign volunteers.",
};

export default async function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  // Missing/misconfigured auth env vars shouldn't take down every page just
  // to decide whether to show the admin nav link -- fall back to "no session"
  // and let each page's own session check surface the real problem.
  const session = await getSession().catch(() => null);

  return (
    <html lang="en">
      <body>
        <GlobalNav session={session} />
        {children}
      </body>
    </html>
  );
}
