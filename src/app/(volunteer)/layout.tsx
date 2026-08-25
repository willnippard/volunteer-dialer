import type { ReactNode } from "react";
import { LanguageToggle } from "@/components/language-toggle";
import { getLocale } from "@/lib/i18n/locale";

export default async function VolunteerLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  return (
    <div lang={locale}>
      <LanguageToggle currentLocale={locale} />
      {children}
    </div>
  );
}
