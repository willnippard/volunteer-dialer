import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createSessionToken, SESSION_COOKIE_NAME, sessionCookieOptions } from "@/lib/auth/session";
import { safeErrorResponse } from "@/app/api/http-error";
import { getDefaultOrganizationId } from "@/lib/organizations/credentials";

// Comparing fixed-length digests rather than the raw strings keeps the check
// timing-independent of how much of the password was correct.
function passwordMatches(supplied: string, expected: string): boolean {
  const a = createHash("sha256").update(supplied).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const configured = process.env.EVENT_CHECK_IN_PASSWORD?.trim();
  if (!configured) {
    // Failing loudly beats treating an unset password as "no password needed"
    // and leaving supporter names open to anyone with the URL.
    return NextResponse.json(
      { error: "Check-in is not configured yet. Ask Will to set the event password." },
      { status: 500 },
    );
  }

  const body = (await request.json().catch(() => null)) as
    | { name?: unknown; password?: unknown }
    | null;
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  // Both failures return the same status and shape: which half was wrong is
  // not information the door screen needs to leak.
  if (!name || !password || !passwordMatches(password, configured)) {
    return NextResponse.json({ error: "Enter your name and the event password." }, { status: 401 });
  }

  try {
    // Door check-in predates organizations and still runs for the default one.
    const orgId = await getDefaultOrganizationId();
    const { token, maxAgeSeconds } = createSessionToken({ role: "event", orgId, name });
    const response = NextResponse.json({ ok: true });
    response.cookies.set(SESSION_COOKIE_NAME, token, sessionCookieOptions(maxAgeSeconds));
    return response;
  } catch (error) {
    return safeErrorResponse(error);
  }
}
