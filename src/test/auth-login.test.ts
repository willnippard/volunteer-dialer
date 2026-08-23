import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "@/lib/auth/password";
import { verifySessionToken } from "@/lib/auth/session";

const findAdminByName = vi.fn();
const findCampaignIdForVolunteerPassword = vi.fn();

vi.mock("@/lib/auth/admins", () => ({
  findAdminByName,
}));

vi.mock("@/lib/campaigns/service", () => ({
  findCampaignIdForVolunteerPassword,
}));

vi.mock("@/lib/campaigns/supabase-repository", () => ({
  SupabaseCampaignRepository: class {},
}));

const { POST } = await import("@/app/api/auth/login/route");

const campaignId = "55555555-5555-4555-8555-555555555555";

function loginRequest(body: unknown) {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/auth/login", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
    findAdminByName.mockResolvedValue(null);
    findCampaignIdForVolunteerPassword.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("sets a signed session cookie carrying the volunteer's name, role, and campaign", async () => {
    findCampaignIdForVolunteerPassword.mockResolvedValue(campaignId);

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "Jamie Rivera" }),
    );

    expect(response.status).toBe(200);
    const cookie = response.cookies.get("dialer_session");
    expect(cookie).toBeDefined();
    expect(verifySessionToken("test-session-secret", cookie!.value)).toEqual({
      sessionId: expect.any(String),
      name: "Jamie Rivera",
      role: "volunteer",
      campaignId,
    });
  });

  it("trims whitespace from the submitted name", async () => {
    findCampaignIdForVolunteerPassword.mockResolvedValue(campaignId);

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "  Jamie Rivera  " }),
    );

    const cookie = response.cookies.get("dialer_session");
    expect(verifySessionToken("test-session-secret", cookie!.value)?.name).toBe("Jamie Rivera");
  });

  it("rejects a password that matches no admin and no active campaign", async () => {
    const response = await POST(loginRequest({ password: "wrong-password", name: "Jamie Rivera" }));

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
  });

  it("rejects a missing password", async () => {
    const response = await POST(loginRequest({ name: "Jamie Rivera" }));

    expect(response.status).toBe(401);
  });

  it("rejects a missing name", async () => {
    const response = await POST(loginRequest({ password: "correct-horse-battery-staple" }));

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
  });

  it("rejects a blank name", async () => {
    const response = await POST(loginRequest({ password: "correct-horse-battery-staple", name: "   " }));

    expect(response.status).toBe(401);
  });

  it("signs in as an admin when the name matches an admin row and the password matches that admin's hash", async () => {
    findAdminByName.mockResolvedValue({
      id: "admin-1",
      name: "Will",
      passwordHash: await hashPassword("smallcat"),
      isSuperAdmin: false,
    });

    const response = await POST(loginRequest({ password: "smallcat", name: "Will" }));

    expect(response.status).toBe(200);
    const cookie = response.cookies.get("dialer_session");
    expect(verifySessionToken("test-session-secret", cookie!.value)).toEqual({
      sessionId: expect.any(String),
      name: "Will",
      role: "admin",
      campaignId: null,
    });
    expect(findCampaignIdForVolunteerPassword).not.toHaveBeenCalled();
  });

  it("rejects a campaign password for a name that belongs to an admin", async () => {
    findAdminByName.mockResolvedValue({
      id: "admin-1",
      name: "Will",
      passwordHash: await hashPassword("smallcat"),
      isSuperAdmin: false,
    });
    findCampaignIdForVolunteerPassword.mockResolvedValue(campaignId);

    const response = await POST(
      loginRequest({ password: "correct-horse-battery-staple", name: "Will" }),
    );

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
  });

  it("rejects an admin's wrong password without falling back to a campaign password", async () => {
    findAdminByName.mockResolvedValue({
      id: "admin-1",
      name: "Will",
      passwordHash: await hashPassword("smallcat"),
      isSuperAdmin: false,
    });

    const response = await POST(loginRequest({ password: "wrong-password", name: "Will" }));

    expect(response.status).toBe(401);
    expect(response.cookies.get("dialer_session")).toBeUndefined();
    expect(findCampaignIdForVolunteerPassword).not.toHaveBeenCalled();
  });
});
