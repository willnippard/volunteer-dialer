import type { NextRequest } from "next/server";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { updateSession } from "@/lib/supabase/update-session";
import { NextResponse } from "next/server";

export async function proxy(request: NextRequest) {
  if (!hasPublicSupabaseConfig()) return NextResponse.next({ request });
  return updateSession(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"],
};
