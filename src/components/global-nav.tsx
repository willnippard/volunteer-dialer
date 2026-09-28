import Link from "next/link";
import { LanguageToggle } from "@/components/language-toggle";
import { SignOutButton } from "@/components/sign-out-button";
import type { Session } from "@/lib/auth/session";
import type { Locale } from "@/lib/i18n/dictionaries";

export function GlobalNav({
  session,
  locale,
  signOutLabel,
}: {
  session: Session | null;
  locale: Locale;
  signOutLabel: string;
}) {
  // Every signed-in screen gets the same utility cluster, so a volunteer is
  // never stranded on a page with no way out. The admin console is English
  // only, so admins don't get the language toggle.
  const isAdmin = session?.role === "admin";

  return (
    <nav className="global-nav" aria-label="Account">
      {isAdmin ? <Link href="/admin">Admin panel</Link> : <LanguageToggle currentLocale={locale} />}
      {session ? <SignOutButton label={signOutLabel} locale={locale} /> : null}
    </nav>
  );
}
