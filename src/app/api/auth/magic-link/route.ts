import { NextResponse } from "next/server";
import { getServerConfig } from "@/lib/config";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { createServerSupabaseClient } from "@/lib/supabase/server";

const GENERIC_MESSAGE = "If that address is approved, a sign-in link is on its way.";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { email?: unknown } | null;
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";

  if (!EMAIL_PATTERN.test(email)) {
    return NextResponse.json({ error: "Enter a complete email address." }, { status: 400 });
  }

  const admin = createAdminSupabaseClient();
  const { data: approval, error: approvalError } = await admin
    .from("approved_users")
    .select("id")
    .eq("email_normalized", email)
    .eq("active", true)
    .maybeSingle();

  if (approvalError) {
    return NextResponse.json(
      { error: "The sign-in email could not be sent. Try again." },
      { status: 503 },
    );
  }

  if (approval) {
    const supabase = await createServerSupabaseClient();
    const config = getServerConfig();
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: {
        shouldCreateUser: true,
        emailRedirectTo: `${config.appBaseUrl}/auth/confirm`,
      },
    });

    if (error) {
      return NextResponse.json(
        { error: "The sign-in email could not be sent. Try again." },
        { status: 503 },
      );
    }
  }

  return NextResponse.json({ message: GENERIC_MESSAGE });
}
