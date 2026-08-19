import { NextResponse } from "next/server";
import { createSessionToken, SESSION_COOKIE_NAME, timingSafeStringEqual } from "@/lib/auth/session";
import { getAuthConfig } from "@/lib/config";

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as
    | { password?: unknown; name?: unknown }
    | null;
  const password = typeof body?.password === "string" ? body.password : "";
  const name = typeof body?.name === "string" ? body.name.trim() : "";

  const { dialerPassword } = getAuthConfig();
  if (!password || !timingSafeStringEqual(password, dialerPassword)) {
    return NextResponse.json({ error: "Incorrect password." }, { status: 401 });
  }
  if (!name) {
    return NextResponse.json({ error: "Enter your name." }, { status: 401 });
  }

  const { token, maxAgeSeconds } = createSessionToken(name);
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
