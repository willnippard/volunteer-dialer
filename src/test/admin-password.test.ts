import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";

const findAdminByName = vi.fn();
const updateAdminPassword = vi.fn();

vi.mock("@/lib/auth/admins", () => ({
  findAdminByName,
  updateAdminPassword,
}));

let sessionCookieValue: string | undefined;

// The session helpers read the incoming request's cookie via Next's ambient
// `cookies()` (next/headers), which only works inside Next's own request
// handling — not when calling a route handler directly in a test. Stand in
// for it with a fake cookie jar the test controls directly.
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "dialer_session" && sessionCookieValue ? { value: sessionCookieValue } : undefined,
  }),
}));

const { POST } = await import("@/app/api/admin/password/route");

function jsonRequest(body: unknown) {
  return new Request("http://localhost/api/admin/password", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/admin/password", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
    vi.stubEnv("DIALER_PASSWORD", "correct-horse-battery-staple");
    sessionCookieValue = createSessionToken("Will", "admin", null).token;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    sessionCookieValue = undefined;
  });

  it("updates the admin's password when the current password is correct", async () => {
    findAdminByName.mockResolvedValue({
      id: "admin-1",
      name: "Will",
      passwordHash: await hashPassword("smallcat"),
    });
    updateAdminPassword.mockResolvedValue(undefined);

    const response = await POST(
      jsonRequest({ currentPassword: "smallcat", newPassword: "new-password-123" }),
    );

    expect(response.status).toBe(200);
    expect(updateAdminPassword).toHaveBeenCalledTimes(1);
    const [id, newHash] = updateAdminPassword.mock.calls[0];
    expect(id).toBe("admin-1");
    expect(newHash).not.toBe("smallcat");
    expect(newHash).toMatch(/^scrypt:/);
  });

  it("rejects an incorrect current password", async () => {
    findAdminByName.mockResolvedValue({
      id: "admin-1",
      name: "Will",
      passwordHash: await hashPassword("smallcat"),
    });

    const response = await POST(
      jsonRequest({ currentPassword: "wrong", newPassword: "new-password-123" }),
    );

    expect(response.status).toBe(401);
    expect(updateAdminPassword).not.toHaveBeenCalled();
  });

  it("rejects a new password that is too short", async () => {
    findAdminByName.mockResolvedValue({
      id: "admin-1",
      name: "Will",
      passwordHash: await hashPassword("smallcat"),
    });

    const response = await POST(jsonRequest({ currentPassword: "smallcat", newPassword: "short" }));

    expect(response.status).toBe(400);
    expect(updateAdminPassword).not.toHaveBeenCalled();
  });

  it("rejects a request with no session", async () => {
    sessionCookieValue = undefined;

    const response = await POST(
      jsonRequest({ currentPassword: "smallcat", newPassword: "new-password-123" }),
    );

    expect(response.status).toBe(401);
    expect(updateAdminPassword).not.toHaveBeenCalled();
  });

  it("rejects a volunteer session (non-admin)", async () => {
    sessionCookieValue = createSessionToken("Jamie Rivera", "volunteer", "66666666-6666-4666-8666-666666666666").token;

    const response = await POST(
      jsonRequest({ currentPassword: "smallcat", newPassword: "new-password-123" }),
    );

    expect(response.status).toBe(401);
    expect(updateAdminPassword).not.toHaveBeenCalled();
  });
});
