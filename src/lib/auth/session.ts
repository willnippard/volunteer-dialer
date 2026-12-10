import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { getAuthConfig } from "@/lib/config";
import { getCookieDomain } from "@/lib/origins";

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

// Bumped whenever the token's shape changes. A token in any other format
// fails verification, which signs its holder out rather than misreading it.
const TOKEN_VERSION = "v2";

// "staff" signs in with their own name and password and works in one
// organization at a time; "volunteer" signs in with a campaign's shared
// password and is a volunteers row in that campaign's organization; "event"
// is door staff at a check-in shift, with no campaign and no admin access.
export type SessionRole = "staff" | "volunteer" | "event";

export interface StaffSession {
  id: string;
  role: "staff";
  staffId: string;
  // The organization the staff member is currently working in; switched from
  // the global nav, and re-checked against their memberships on every request.
  orgId: string;
  name: string;
}

export interface VolunteerSession {
  id: string;
  role: "volunteer";
  volunteerId: string;
  campaignId: string;
  orgId: string;
  // The display name at sign-in, kept as the snapshot written alongside each
  // call and interaction.
  name: string;
}

export interface EventSession {
  id: string;
  role: "event";
  orgId: string;
  name: string;
}

export type Session = StaffSession | VolunteerSession | EventSession;

export type SessionClaims =
  | Omit<StaffSession, "id">
  | Omit<VolunteerSession, "id">
  | Omit<EventSession, "id">;

// Not signed in, or signed in as something that no longer exists (401).
export class AuthorizationError extends Error {
  constructor(message = "You are not authorized to do that.") {
    super(message);
    this.name = "AuthorizationError";
  }
}

// Signed in, but without the role or permission this needs (403).
export class ForbiddenError extends Error {
  constructor(message = "You don't have permission to do that.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

// Every field is URI-encoded so none can contain the "." separator.
function encode(value: string): string {
  return encodeURIComponent(value).replace(/\./g, "%2E");
}

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

export function signSessionToken(
  secret: string,
  sessionId: string,
  claims: SessionClaims,
  expiresAtMs: number,
): string {
  const subjectId =
    claims.role === "staff" ? claims.staffId : claims.role === "volunteer" ? claims.volunteerId : "";
  const campaignId = claims.role === "volunteer" ? claims.campaignId : "";
  const payload = [
    TOKEN_VERSION,
    sessionId,
    claims.role,
    subjectId,
    claims.orgId,
    campaignId,
    claims.name,
    String(expiresAtMs),
  ]
    .map(encode)
    .join(".");
  return `${payload}.${sign(secret, payload)}`;
}

export function verifySessionToken(secret: string, token: string, now = Date.now()): Session | null {
  const parts = token.split(".");
  if (parts.length !== 9) return null;
  const signature = parts[8];
  const payload = parts.slice(0, 8).join(".");

  const expected = Buffer.from(sign(secret, payload), "hex");
  const actual = Buffer.from(signature, "hex");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;

  let fields: string[];
  try {
    fields = parts.slice(0, 8).map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  const [version, sessionId, role, subjectId, orgId, campaignId, name, expiresAtRaw] = fields;
  if (version !== TOKEN_VERSION) return null;

  const expiresAtMs = Number(expiresAtRaw);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= now) return null;

  if (!sessionId || !orgId || !name) return null;

  // Each role carries exactly the ids it needs and no others, so a malformed
  // or hand-edited token can't produce a session that breaks the invariants
  // downstream code relies on.
  if (role === "staff") {
    if (!subjectId || campaignId) return null;
    return { id: sessionId, role, staffId: subjectId, orgId, name };
  }
  if (role === "volunteer") {
    if (!subjectId || !campaignId) return null;
    return { id: sessionId, role, volunteerId: subjectId, campaignId, orgId, name };
  }
  if (role === "event") {
    if (subjectId || campaignId) return null;
    return { id: sessionId, role, orgId, name };
  }
  return null;
}

export function createSessionToken(claims: SessionClaims): { token: string; maxAgeSeconds: number } {
  const { authSessionSecret } = getAuthConfig();
  const expiresAtMs = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  return {
    token: signSessionToken(authSessionSecret, randomUUID(), claims, expiresAtMs),
    maxAgeSeconds: SESSION_MAX_AGE_SECONDS,
  };
}

export function sessionCookieName(): string {
  return getCookieDomain() ? "suite_session" : "dialer_session";
}

export function sessionCookieOptions(maxAgeSeconds: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
    domain: getCookieDomain(),
  };
}

export async function getSession(): Promise<Session | null> {
  const { authSessionSecret } = getAuthConfig();
  const cookieStore = await cookies();
  const token = cookieStore.get(sessionCookieName())?.value;
  if (!token) return null;
  return verifySessionToken(authSessionSecret, token);
}

export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) throw new AuthorizationError();
  return session;
}

// Checks the cookie only. Routes that act on organization data go through
// requireStaff (src/lib/auth/guards.ts), which also re-checks the membership.
export async function requireStaffSession(): Promise<StaffSession> {
  const session = await requireSession();
  if (session.role !== "staff") throw new AuthorizationError();
  return session;
}

export async function requireVolunteerSession(): Promise<VolunteerSession> {
  const session = await requireSession();
  if (session.role !== "volunteer") throw new AuthorizationError();
  return session;
}

export async function requireEventSession(): Promise<EventSession> {
  const session = await requireSession();
  if (session.role !== "event") throw new AuthorizationError();
  return session;
}
