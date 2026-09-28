"use client";

import { useSyncExternalStore } from "react";
import type { Locale } from "@/lib/i18n/dictionaries";
import {
  isSignOutLocked,
  isSignOutLockedOnServer,
  subscribeSignOutLock,
} from "@/lib/ui/sign-out-lock";

export function SignOutButton({ label, locale }: { label: string; locale: Locale }) {
  const locked = useSyncExternalStore(subscribeSignOutLock, isSignOutLocked, isSignOutLockedOnServer);

  return (
    <form action="/api/auth/sign-out" method="post">
      {/* The nav sits outside the locale-scoped wrapper in the volunteer
          layout, so the label carries its own lang. */}
      <button className="text-button" type="submit" disabled={locked} lang={locale}>
        {label}
      </button>
    </form>
  );
}
