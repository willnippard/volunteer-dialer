"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { setLocale } from "@/lib/i18n/actions";
import type { Locale } from "@/lib/i18n/dictionaries";

export function LanguageToggle({ currentLocale }: { currentLocale: Locale }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function choose(locale: Locale) {
    if (locale === currentLocale || pending) return;
    startTransition(async () => {
      await setLocale(locale);
      router.refresh();
    });
  }

  return (
    <div className="language-toggle" role="group" aria-label="Language">
      <button
        type="button"
        className={currentLocale === "en" ? "language-toggle-option is-active" : "language-toggle-option"}
        onClick={() => choose("en")}
        disabled={pending}
      >
        EN
      </button>
      <button
        type="button"
        className={currentLocale === "fr" ? "language-toggle-option is-active" : "language-toggle-option"}
        onClick={() => choose("fr")}
        disabled={pending}
      >
        FR
      </button>
    </div>
  );
}
