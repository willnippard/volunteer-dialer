import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifySessionToken } from "@/lib/auth/session";

function loginRequest(body: unknown) {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/auth/login", () => {
  beforeEach(() => {
    vi.stubEnv("DIALER_PASSWORD", "correct-horse-battery-staple");
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("sets a signed session cookie carrying the volunteer's name", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "Jamie Rivera" }),
    );

    expect(response.status).toBe(200);
    const cookie = response.cookies.get("dialer_session");
    expect(cookie).toBeDefined();
    expect(verifySessionToken("test-session-secret", cookie!.value)).toEqual({
      sessionId: expect.any(String),
      name: "Jamie Rivera",
    });
  });

  it("trims whitespace from the submitted name", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "  Jamie Rivera  " }),
    );

    const cookie = response.cookies.get("dialer_session");
    expect(verifySessionToken("test-session-secret", cookie!.value)?.name).toBe("Jamie Rivera");
  });

  it("rejects an incorrect password without setting a cookie", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(
      loginRequest({ password: "wrong-password", name: "Jamie Rivera" }),
    );

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
  });

  it("rejects a missing password", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(loginRequest({ name: "Jamie Rivera" }));

    expect(response.status).toBe(401);
  });

  it("rejects a missing name", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(loginRequest({ password: "correct-horse-battery-staple" }));

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
  });

  it("rejects a blank name", async () => {
    const { POST } = await import("@/app/api/auth/login/route");

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "   " }),
    );

    expect(response.status).toBe(401);
  });
});
