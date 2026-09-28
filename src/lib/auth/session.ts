import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { getAuthConfig } from "@/lib/config";

export const SESSION_COOKIE_NAME = "dialer_session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

// "event" is door staff at a check-in shift: one shared event password, no
// campaign, and no access to the dialer or the admin console.
export type SessionRole = "volunteer" | "admin" | "event";

export interface Session {
  id: string;
  name: string;
  role: SessionRole;
  campaignId: string | null;
}

export interface VolunteerSession extends Session {
  role: "volunteer";
  campaignId: string;
}

export class AuthorizationError extends Error {
  constructor() {
    super("You are not authorized to use the call desk.");
    this.name = "AuthorizationError";
  }
}

export function signSessionToken(
  secret: string,
  sessionId: string,
  name: string,
  role: SessionRole,
  campaignId: string | null,
  expiresAtMs: number,
): string {
  const encodedName = encodeURIComponent(name).replace(/\./g, '%2E');
  const payload = `${sessionId}.${encodedName}.${role}.${campaignId ?? ""}.${expiresAtMs}`;
  const signature = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${signature}`;
}

export function verifySessionToken(
  secret: string,
  token: string,
  now = Date.now(),
): { sessionId: string; name: string; role: SessionRole; campaignId: string | null } | null {
  const parts = token.split(".");
  if (parts.length !== 6) return null;
  const [sessionId, encodedName, roleRaw, campaignIdRaw, expiresAtRaw, signature] = parts;
  const expiresAtMs = Number(expiresAtRaw);
  if (!sessionId || !encodedName || !signature || !Number.isFinite(expiresAtMs)) return null;
  if (roleRaw !== "volunteer" && roleRaw !== "admin" && roleRaw !== "event") return null;
  // A volunteer session must always carry the campaign it signed into; no
  // other role ever carries one (admin campaign access is looked up live from
  // campaign_owners/is_super_admin, not from the token, and door staff have no
  // campaign at all). Reject either mismatch here so a tampered or malformed
  // token can't produce a Session that violates that invariant downstream.
  if (roleRaw === "volunteer" && !campaignIdRaw) return null;
  if (roleRaw !== "volunteer" && campaignIdRaw) return null;

  const expectedSignature = createHmac("sha256", secret)
    .update(`${sessionId}.${encodedName}.${roleRaw}.${campaignIdRaw}.${expiresAtRaw}`)
    .digest("hex");
  const expectedBuffer = Buffer.from(expectedSignature, "hex");
  const actualBuffer = Buffer.from(signature, "hex");
  if (expectedBuffer.length !== actualBuffer.length) return null;
  if (!timingSafeEqual(expectedBuffer, actualBuffer)) return null;
  if (expiresAtMs <= now) return null;

  let name: string;
  try {
    name = decodeURIComponent(encodedName);
  } catch {
    return null;
  }

  return { sessionId, name, role: roleRaw, campaignId: campaignIdRaw || null };
}

export function createSessionToken(
  name: string,
  role: SessionRole,
  campaignId: string | null,
): { token: string; maxAgeSeconds: number } {
  const { authSessionSecret } = getAuthConfig();
  const sessionId = randomUUID();
  const expiresAtMs = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  return {
    token: signSessionToken(authSessionSecret, sessionId, name, role, campaignId, expiresAtMs),
    maxAgeSeconds: SESSION_MAX_AGE_SECONDS,
  };
}

export async function getSession(): Promise<Session | null> {
  const { authSessionSecret } = getAuthConfig();
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;

  const verified = verifySessionToken(authSessionSecret, token);
  return verified
    ? { id: verified.sessionId, name: verified.name, role: verified.role, campaignId: verified.campaignId }
    : null;
}

export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) throw new AuthorizationError();
  return session;
}

export async function requireAdminSession(): Promise<Session> {
  const session = await requireSession();
  if (session.role !== "admin") throw new AuthorizationError();
  return session;
}

export async function requireVolunteerSession(): Promise<VolunteerSession> {
  const session = await requireSession();
  if (session.role !== "volunteer" || !session.campaignId) throw new AuthorizationError();
  return session as VolunteerSession;
}

export async function requireEventSession(): Promise<Session> {
  const session = await requireSession();
  if (session.role !== "event") throw new AuthorizationError();
  return session;
}
