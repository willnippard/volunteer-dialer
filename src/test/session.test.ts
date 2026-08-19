import { describe, expect, it } from "vitest";
import { signSessionToken, verifySessionToken } from "@/lib/auth/session";

const secret = "test-secret";

describe("session token", () => {
  it("round-trips a session id signed with the same secret", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toBe(sessionId);
  });

  it("rejects a token whose signature was tampered with", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, Date.now() + 1000);
    const [payload] = token.split(".");
    const tampered = `${payload}.deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef`;

    expect(verifySessionToken(secret, tampered)).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, Date.now() + 1000);

    expect(verifySessionToken("other-secret", token)).toBeNull();
  });

  it("rejects an expired token", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, Date.now() - 1000);

    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects a malformed token", () => {
    expect(verifySessionToken(secret, "not-a-real-token")).toBeNull();
  });
});
