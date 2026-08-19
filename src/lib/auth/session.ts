import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { getAuthConfig } from "@/lib/config";

export const SESSION_COOKIE_NAME = "dialer_session";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

export interface Session {
  id: string;
  name: string;
}

export class AuthorizationError extends Error {
  constructor() {
    super("You are not authorized to use the call desk.");
    this.name = "AuthorizationError";
  }
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const aHash = createHash("sha256").update(a).digest();
  const bHash = createHash("sha256").update(b).digest();
  return timingSafeEqual(aHash, bHash);
}

export function signSessionToken(
  secret: string,
  sessionId: string,
  name: string,
  expiresAtMs: number,
): string {
  const encodedName = encodeURIComponent(name).replace(/\./g, '%2E');
  const payload = `${sessionId}.${encodedName}.${expiresAtMs}`;
  const signature = createHmac("sha256", secret).update(payload).digest("hex");
  return `${payload}.${signature}`;
}

export function verifySessionToken(
  secret: string,
  token: string,
  now = Date.now(),
): { sessionId: string; name: string } | null {
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [sessionId, encodedName, expiresAtRaw, signature] = parts;
  const expiresAtMs = Number(expiresAtRaw);
  if (!sessionId || !encodedName || !signature || !Number.isFinite(expiresAtMs)) return null;

  const expectedSignature = createHmac("sha256", secret)
    .update(`${sessionId}.${encodedName}.${expiresAtRaw}`)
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

  return { sessionId, name };
}

export function createSessionToken(name: string): { token: string; maxAgeSeconds: number } {
  const { authSessionSecret } = getAuthConfig();
  const sessionId = randomUUID();
  const expiresAtMs = Date.now() + SESSION_MAX_AGE_SECONDS * 1000;
  return {
    token: signSessionToken(authSessionSecret, sessionId, name, expiresAtMs),
    maxAgeSeconds: SESSION_MAX_AGE_SECONDS,
  };
}

export async function getSession(): Promise<Session | null> {
  const { authSessionSecret } = getAuthConfig();
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;

  const verified = verifySessionToken(authSessionSecret, token);
  return verified ? { id: verified.sessionId, name: verified.name } : null;
}

export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) throw new AuthorizationError();
  return session;
}
