import { NextResponse } from "next/server";
import { resolveStaffActor } from "@/lib/auth/guards";
import {
  AuthorizationError,
  createSessionToken,
  ForbiddenError,
  requireStaffSession,
  SESSION_COOKIE_NAME,
  sessionCookieOptions,
} from "@/lib/auth/session";
import { safeErrorResponse } from "@/app/api/http-error";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Switches the organization a staff member is working in. The new session is
// only issued once resolveStaffActor accepts it -- a member of that
// organization, or a super admin -- so switching can't reach an organization
// the cookie alone would let through.
export async function POST(request: Request) {
  try {
    const session = await requireStaffSession();
    const body = (await request.json().catch(() => null)) as { orgId?: unknown } | null;
    const orgId = typeof body?.orgId === "string" ? body.orgId : "";
    if (!UUID_PATTERN.test(orgId)) {
      return NextResponse.json({ error: "Choose an organization." }, { status: 400 });
    }

    const switched = { ...session, orgId };
    try {
      await resolveStaffActor(switched);
    } catch (error) {
      // Signed in fine, just not allowed there: say so, rather than the
      // "no longer a member" wording meant for someone removed mid-session.
      if (error instanceof AuthorizationError) throw new ForbiddenError("You don't belong to that organization.");
      throw error;
    }

    const { token, maxAgeSeconds } = createSessionToken(switched);
    const response = NextResponse.json({ ok: true });
    response.cookies.set(SESSION_COOKIE_NAME, token, sessionCookieOptions(maxAgeSeconds));
    return response;
  } catch (error) {
    return safeErrorResponse(error);
  }
}
