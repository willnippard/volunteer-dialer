import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse } from "next/server";
import { getApprovedUser } from "@/lib/auth/approved-user";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const allowedTypes = new Set<EmailOtpType>(["email", "magiclink", "signup"]);

export async function GET(request: Request) {
  const url = new URL(request.url);
  const tokenHash = url.searchParams.get("token_hash");
  const rawType = url.searchParams.get("type") as EmailOtpType | null;
  const requestedNext = url.searchParams.get("next") || "/";
  const next = requestedNext.startsWith("/") && !requestedNext.startsWith("//") ? requestedNext : "/";

  if (!tokenHash || !rawType || !allowedTypes.has(rawType)) {
    return NextResponse.redirect(new URL("/?auth=failed", url.origin));
  }

  const supabase = await createServerSupabaseClient();
  const { error } = await supabase.auth.verifyOtp({ type: rawType, token_hash: tokenHash });

  if (error || !(await getApprovedUser())) {
    await supabase.auth.signOut();
    return NextResponse.redirect(new URL("/?auth=failed", url.origin));
  }

  return NextResponse.redirect(new URL(next, url.origin));
}
