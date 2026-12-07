import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken } from "@/lib/auth/session";
import { hashPassword } from "@/lib/auth/password";

const findById = vi.fn();
const updatePassword = vi.fn();

vi.mock("@/lib/auth/staff", () => ({
  SupabaseStaffRepository: class {
    findById = findById;
    updatePassword = updatePassword;
  },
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

async function staffMember(password: string) {
  return {
    id: "admin-1",
    name: "Will",
    passwordHash: await hashPassword(password),
    isSuperAdmin: false,
    mustChangePassword: false,
  };
}

describe("POST /api/admin/password", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
    sessionCookieValue = createSessionToken({
      role: "staff",
      staffId: "admin-1",
      orgId: "org-1",
      name: "Will",
    }).token;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    sessionCookieValue = undefined;
  });

  it("updates the staff member's password when the current password is correct", async () => {
    findById.mockResolvedValue(await staffMember("smallcat"));
    updatePassword.mockResolvedValue(undefined);

    const response = await POST(
      jsonRequest({ currentPassword: "smallcat", newPassword: "new-password-123" }),
    );

    expect(response.status).toBe(200);
    expect(findById).toHaveBeenCalledWith("admin-1");
    expect(updatePassword).toHaveBeenCalledTimes(1);
    const [id, newHash] = updatePassword.mock.calls[0];
    expect(id).toBe("admin-1");
    expect(newHash).not.toBe("smallcat");
    expect(newHash).toMatch(/^scrypt:/);
  });

  it("rejects an incorrect current password", async () => {
    findById.mockResolvedValue(await staffMember("smallcat"));

    const response = await POST(
      jsonRequest({ currentPassword: "wrong", newPassword: "new-password-123" }),
    );

    expect(response.status).toBe(401);
    expect(updatePassword).not.toHaveBeenCalled();
  });

  it("rejects a new password that is too short", async () => {
    findById.mockResolvedValue(await staffMember("smallcat"));

    const response = await POST(jsonRequest({ currentPassword: "smallcat", newPassword: "short" }));

    expect(response.status).toBe(400);
    expect(updatePassword).not.toHaveBeenCalled();
  });

  it("rejects when the session's staff member no longer exists", async () => {
    findById.mockResolvedValue(null);

    const response = await POST(
      jsonRequest({ currentPassword: "smallcat", newPassword: "new-password-123" }),
    );

    expect(response.status).toBe(401);
    expect(updatePassword).not.toHaveBeenCalled();
  });

  it("rejects a request with no session", async () => {
    sessionCookieValue = undefined;

    const response = await POST(
      jsonRequest({ currentPassword: "smallcat", newPassword: "new-password-123" }),
    );

    expect(response.status).toBe(401);
    expect(updatePassword).not.toHaveBeenCalled();
  });

  it("rejects a volunteer session (non-staff)", async () => {
    sessionCookieValue = createSessionToken({
      role: "volunteer",
      volunteerId: "volunteer-1",
      campaignId: "66666666-6666-4666-8666-666666666666",
      orgId: "org-1",
      name: "Jamie Rivera",
    }).token;

    const response = await POST(
      jsonRequest({ currentPassword: "smallcat", newPassword: "new-password-123" }),
    );

    expect(response.status).toBe(401);
    expect(updatePassword).not.toHaveBeenCalled();
    expect(findById).not.toHaveBeenCalled();
  });
});
