import Link from "next/link";
import type { Session } from "@/lib/auth/session";

export function GlobalNav({ session }: { session: Session | null }) {
  return session?.role === "admin" ? (
    <nav className="global-nav">
      <Link href="/admin">Admin panel</Link>
    </nav>
  ) : null;
}
