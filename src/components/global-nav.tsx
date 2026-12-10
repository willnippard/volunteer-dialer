import Link from "next/link";
import { LanguageToggle } from "@/components/language-toggle";
import { SignOutButton } from "@/components/sign-out-button";
import type { Session } from "@/lib/auth/session";
import type { Locale } from "@/lib/i18n/dictionaries";
import { phonebankUrl, suiteUrl } from "@/lib/origins";

export function GlobalNav({
  session,
  locale,
  signOutLabel,
}: {
  session: Session | null;
  locale: Locale;
  signOutLabel: string;
}) {
  // Every signed-in screen gets the same utility cluster, so nobody is ever
  // stranded on a page with no way out. The admin console is English only, so
  // staff don't get the language toggle; door staff don't either, since the
  // check-in screen carries its own links and nobody picks a language at a
  // loud entrance.
  const isAdmin = session?.role === "staff";
  const isDoorStaff = session?.role === "event";

  return (
    <nav className="global-nav" aria-label="Account">
      {isAdmin ? <Link href={phonebankUrl("/campaigns")}>Phone Bank</Link> : null}
      {isAdmin ? <Link href={suiteUrl("/admin")}>Admin</Link> : null}
      {isAdmin || isDoorStaff ? null : <LanguageToggle currentLocale={locale} />}
      {session ? <SignOutButton label={signOutLabel} locale={locale} /> : null}
    </nav>
  );
}
