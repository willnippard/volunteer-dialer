import { describe, expect, it } from "vitest";
import { signSessionToken, verifySessionToken } from "@/lib/auth/session";

const secret = "test-secret";

describe("session token", () => {
  it("round-trips a session id and name signed with the same secret", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Jamie Rivera", Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toEqual({ sessionId, name: "Jamie Rivera" });
  });

  it("round-trips a name containing special characters", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "O'Brien & Co.", Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toEqual({ sessionId, name: "O'Brien & Co." });
  });

  it("rejects a token whose signature was tampered with", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Jamie Rivera", Date.now() + 1000);
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]}.deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef`;

    expect(verifySessionToken(secret, tampered)).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Jamie Rivera", Date.now() + 1000);

    expect(verifySessionToken("other-secret", token)).toBeNull();
  });

  it("rejects an expired token", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Jamie Rivera", Date.now() - 1000);

    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects a malformed token", () => {
    expect(verifySessionToken(secret, "not-a-real-token")).toBeNull();
  });
});
