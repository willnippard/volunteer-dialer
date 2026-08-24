import { NextResponse } from "next/server";
import { findAdminByName, updateAdminName } from "@/lib/auth/admins";
import { createSessionToken, requireAdminSession, SESSION_COOKIE_NAME } from "@/lib/auth/session";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request) {
  try {
    const session = await requireAdminSession();

    const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";

    if (!name) {
      return NextResponse.json({ error: "Enter a name." }, { status: 400 });
    }

    const admin = await findAdminByName(session.name);
    if (!admin) {
      return NextResponse.json({ error: "Could not find your admin account." }, { status: 401 });
    }

    if (name.toLowerCase() !== admin.name.toLowerCase()) {
      const existing = await findAdminByName(name);
      if (existing && existing.id !== admin.id) {
        return NextResponse.json({ error: "That name is already taken." }, { status: 409 });
      }
    }

    await updateAdminName(admin.id, name);

    // The session cookie is signed with the admin's name (see session.ts), so
    // it must be re-issued here or the next request would fail to resolve
    // back to this admin row until they signed in again.
    const { token, maxAgeSeconds } = createSessionToken(name, session.role, session.campaignId);
    const response = NextResponse.json({ ok: true });
    response.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: maxAgeSeconds,
    });
    return response;
  } catch (error) {
    return safeErrorResponse(error);
  }
}
