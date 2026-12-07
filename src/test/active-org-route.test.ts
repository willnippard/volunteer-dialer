import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthorizationError, createSessionToken, verifySessionToken } from "@/lib/auth/session";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const resolveStaffActor = vi.fn();

vi.mock("@/lib/auth/guards", () => ({ resolveStaffActor }));

let sessionCookieValue: string | undefined;
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "dialer_session" && sessionCookieValue ? { value: sessionCookieValue } : undefined),
  }),
}));

const { POST } = await import("@/app/api/admin/active-org/route");

function switchRequest(orgId: unknown) {
  return new Request("http://localhost/api/admin/active-org", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ orgId }),
  });
}

describe("POST /api/admin/active-org", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
    sessionCookieValue = createSessionToken({ role: "staff", staffId: "staff-1", orgId: ORG, name: "Pat" }).token;
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("re-issues the session for an organization the staff member can work in", async () => {
    resolveStaffActor.mockResolvedValue({});

    const response = await POST(switchRequest(OTHER_ORG));

    expect(response.status).toBe(200);
    expect(resolveStaffActor).toHaveBeenCalledWith(expect.objectContaining({ staffId: "staff-1", orgId: OTHER_ORG }));
    const cookie = response.headers.get("set-cookie")?.match(/dialer_session=([^;]+)/)?.[1];
    expect(verifySessionToken("test-session-secret", decodeURIComponent(cookie!))).toMatchObject({
      role: "staff",
      staffId: "staff-1",
      orgId: OTHER_ORG,
    });
  });

  it("refuses an organization the membership check rejects, and keeps the old session", async () => {
    resolveStaffActor.mockRejectedValue(new AuthorizationError("You're no longer a member of this organization."));

    const response = await POST(switchRequest(OTHER_ORG));

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "You don't belong to that organization." });
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("rejects something that isn't an organization id", async () => {
    const response = await POST(switchRequest("not-an-id"));
    expect(response.status).toBe(400);
    expect(resolveStaffActor).not.toHaveBeenCalled();
  });

  it("refuses a volunteer session", async () => {
    sessionCookieValue = createSessionToken({
      role: "volunteer",
      volunteerId: "v",
      campaignId: "c",
      orgId: ORG,
      name: "Jamie",
    }).token;
    const response = await POST(switchRequest(OTHER_ORG));
    expect(response.status).toBe(401);
  });
});
