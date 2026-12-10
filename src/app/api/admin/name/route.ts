import { NextResponse } from "next/server";
import { createSessionToken, requireStaffSession, SESSION_COOKIE_NAME, sessionCookieOptions } from "@/lib/auth/session";
import { normalizeStaffName, SupabaseStaffRepository } from "@/lib/auth/staff";
import { safeErrorResponse } from "@/app/api/http-error";

export async function POST(request: Request) {
  try {
    const session = await requireStaffSession();

    const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
    const name = typeof body?.name === "string" ? body.name.trim() : "";

    if (!name) {
      return NextResponse.json({ error: "Enter a name." }, { status: 400 });
    }

    const repository = new SupabaseStaffRepository();
    const staff = await repository.findById(session.staffId);
    if (!staff) {
      return NextResponse.json({ error: "Could not find your account." }, { status: 401 });
    }

    // Names are unique across the platform: sign-in looks staff up by name.
    if (normalizeStaffName(name) !== normalizeStaffName(staff.name)) {
      const existing = await repository.findByName(name);
      if (existing && existing.id !== staff.id) {
        return NextResponse.json({ error: "That name is already taken." }, { status: 409 });
      }
    }

    await repository.updateName(staff.id, name);

    // The session resolves staff by id, so it keeps working; it's re-issued
    // only so the name shown in the nav is current.
    const { token, maxAgeSeconds } = createSessionToken({ ...session, name });
    const response = NextResponse.json({ ok: true });
    response.cookies.set(SESSION_COOKIE_NAME, token, sessionCookieOptions(maxAgeSeconds));
    return response;
  } catch (error) {
    return safeErrorResponse(error);
  }
}
