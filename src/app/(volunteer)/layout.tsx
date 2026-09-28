import type { ReactNode } from "react";
import { getLocale } from "@/lib/i18n/locale";

export default async function VolunteerLayout({ children }: { children: ReactNode }) {
  const locale = await getLocale();
  return <div lang={locale}>{children}</div>;
}
