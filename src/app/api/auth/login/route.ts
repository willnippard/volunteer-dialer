import { NextResponse } from "next/server";
import { findAdminByName } from "@/lib/auth/admins";
import { verifyPassword } from "@/lib/auth/password";
import { createSessionToken, SESSION_COOKIE_NAME, type SessionRole } from "@/lib/auth/session";
import { findCampaignIdForVolunteerPassword } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as
    | { password?: unknown; name?: unknown }
    | null;
  const password = typeof body?.password === "string" ? body.password : "";
  const name = typeof body?.name === "string" ? body.name.trim() : "";

  if (!name) {
    return NextResponse.json({ error: "Enter your name." }, { status: 401 });
  }
  if (!password) {
    return NextResponse.json({ error: "Incorrect password." }, { status: 401 });
  }

  // A name that matches an admin row is checked only against that admin's own
  // password — it never falls back to a campaign password, since that would
  // let anyone sign in as that admin's identity.
  const admin = await findAdminByName(name);
  let role: SessionRole;
  let campaignId: string | null;

  if (admin) {
    if (!(await verifyPassword(password, admin.passwordHash))) {
      return NextResponse.json({ error: "Incorrect password." }, { status: 401 });
    }
    role = "admin";
    campaignId = null;
  } else {
    const matchedCampaignId = await findCampaignIdForVolunteerPassword(
      password,
      new SupabaseCampaignRepository(),
    );
    if (!matchedCampaignId) {
      return NextResponse.json({ error: "Incorrect password." }, { status: 401 });
    }
    role = "volunteer";
    campaignId = matchedCampaignId;
  }

  const { token, maxAgeSeconds } = createSessionToken(name, role, campaignId);
  const response = NextResponse.json({ ok: true });
  response.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: maxAgeSeconds,
  });
  return response;
}
