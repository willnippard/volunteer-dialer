import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "@/lib/auth/password";
import { verifySessionToken } from "@/lib/auth/session";
import type { StaffMember } from "@/lib/auth/staff";
import type { Membership } from "@/lib/organizations/domain";
import { FakeVolunteerRepository } from "@/test/fake-volunteer-repository";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";
const DEFAULT_ORG = "33333333-3333-4333-8333-333333333333";
const CAMPAIGN = "55555555-5555-4555-8555-555555555555";

let staffByName: Record<string, StaffMember> = {};
let memberships: Membership[] = [];
let campaignRow: { id: string; orgId: string; slug: string; requireRoster: boolean } | null = null;
let volunteers = new FakeVolunteerRepository();
const findCampaignIdForVolunteerPassword = vi.fn();

vi.mock("@/lib/auth/staff", () => ({
  SupabaseStaffRepository: class {
    async findByName(name: string) {
      return staffByName[name.trim().toLowerCase()] ?? null;
    }
  },
}));
vi.mock("@/lib/organizations/supabase-repository", () => ({
  SupabaseOrganizationRepository: class {
    async listMemberships(staffId: string) {
      return memberships.filter((m) => m.staffId === staffId);
    }
    async findDefault() {
      return { id: DEFAULT_ORG };
    }
  },
}));
vi.mock("@/phonebank/lib/campaigns/service", () => ({ findCampaignIdForVolunteerPassword }));
vi.mock("@/phonebank/lib/campaigns/supabase-repository", () => ({
  SupabaseCampaignRepository: class {
    async findById(id: string) {
      return campaignRow?.id === id ? campaignRow : null;
    }
  },
}));
vi.mock("@/lib/volunteers/supabase-repository", () => ({
  SupabaseVolunteerRepository: class {
    constructor() {
      return volunteers;
    }
  },
}));

const { POST } = await import("@/app/api/auth/login/route");

function loginRequest(body: unknown) {
  return new Request("http://localhost/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function sessionFrom(response: Response & { cookies?: { get(name: string): { value: string } | undefined } }) {
  const cookie = (response as unknown as { cookies: { get(name: string): { value: string } | undefined } }).cookies.get(
    "dialer_session",
  );
  return cookie ? verifySessionToken("test-session-secret", cookie.value) : null;
}

async function addStaff(name: string, password: string, overrides: Partial<StaffMember> = {}) {
  const member: StaffMember = {
    id: `staff-${name}`,
    name,
    passwordHash: await hashPassword(password),
    isSuperAdmin: false,
    mustChangePassword: false,
    ...overrides,
  };
  staffByName[name.toLowerCase()] = member;
  return member;
}

describe("POST /api/auth/login", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
    staffByName = {};
    memberships = [];
    volunteers = new FakeVolunteerRepository();
    campaignRow = { id: CAMPAIGN, orgId: ORG, slug: "prairies", requireRoster: false };
    findCampaignIdForVolunteerPassword.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  describe("staff", () => {
    it("signs staff into their organization", async () => {
      const pat = await addStaff("Pat", "pat-password");
      memberships = [{ staffId: pat.id, orgId: ORG, role: "organizer", permissions: {} as never }];

      const response = await POST(loginRequest({ name: " pat ", password: "pat-password" }));

      expect(response.status).toBe(200);
      expect(sessionFrom(response)).toMatchObject({ role: "staff", staffId: pat.id, orgId: ORG, name: "Pat" });
    });

    it("never falls back to a campaign password for a staff member's name", async () => {
      await addStaff("Pat", "pat-password");
      findCampaignIdForVolunteerPassword.mockResolvedValue(CAMPAIGN);

      const response = await POST(loginRequest({ name: "Pat", password: "the-campaign-password" }));

      expect(response.status).toBe(401);
      expect(sessionFrom(response)).toBeNull();
      expect(findCampaignIdForVolunteerPassword).not.toHaveBeenCalled();
    });

    it("starts a super admin with no memberships in the default organization", async () => {
      await addStaff("Will", "will-password", { isSuperAdmin: true });
      const response = await POST(loginRequest({ name: "Will", password: "will-password" }));
      expect(sessionFrom(response)).toMatchObject({ role: "staff", orgId: DEFAULT_ORG });
    });

    it("turns away staff who belong to no organization", async () => {
      await addStaff("Lee", "lee-password");
      const response = await POST(loginRequest({ name: "Lee", password: "lee-password" }));
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining("organization") });
    });
  });

  describe("volunteers", () => {
    beforeEach(() => {
      findCampaignIdForVolunteerPassword.mockResolvedValue(CAMPAIGN);
    });

    it("signs a known volunteer into the campaign the password belongs to", async () => {
      const samantha = volunteers.add(ORG, "Samantha Lee", "samantha lee");

      const response = await POST(loginRequest({ name: "  samantha   LEE ", password: "campaign-password" }));

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ ok: true, role: "volunteer", name: "Samantha Lee" });
      expect(sessionFrom(response)).toMatchObject({
        role: "volunteer",
        volunteerId: samantha.id,
        campaignId: CAMPAIGN,
        orgId: ORG,
        name: "Samantha Lee",
      });
    });

    it("asks an unknown name to choose, without signing in", async () => {
      volunteers.add(ORG, "Samantha Lee", "samantha lee");

      const response = await POST(loginRequest({ name: "Samantha", password: "campaign-password" }));

      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: "choose-name", allowNew: true });
      expect(sessionFrom(response)).toBeNull();
    });

    it("signs in the name picked on the second attempt", async () => {
      const samantha = volunteers.add(ORG, "Samantha Lee", "samantha lee");
      const response = await POST(
        loginRequest({ name: "Samantha", password: "campaign-password", volunteerId: samantha.id }),
      );
      expect(sessionFrom(response)).toMatchObject({ volunteerId: samantha.id });
    });

    it("creates a new volunteer when they say they're new", async () => {
      const response = await POST(
        loginRequest({ name: "Zoé Tremblay", password: "campaign-password", createNew: true }),
      );
      expect(sessionFrom(response)).toMatchObject({ role: "volunteer", name: "Zoé Tremblay" });
      expect(volunteers.volunteers.map((v) => v.nameKey)).toEqual(["zoe tremblay"]);
    });

    it("refuses a picked volunteer from another organization", async () => {
      const outsider = volunteers.add(OTHER_ORG, "Samantha Lee", "samantha lee");
      const response = await POST(
        loginRequest({ name: "Samantha", password: "campaign-password", volunteerId: outsider.id }),
      );
      expect(response.status).toBe(400);
      expect(sessionFrom(response)).toBeNull();
    });

    it("refuses to add a new name to a roster campaign", async () => {
      campaignRow = { ...campaignRow!, requireRoster: true };
      const response = await POST(loginRequest({ name: "New Person", password: "campaign-password", createNew: true }));
      expect(response.status).toBe(400);
      expect(sessionFrom(response)).toBeNull();
    });
  });

  it("rejects a password that matches no staff member and no open campaign", async () => {
    const response = await POST(loginRequest({ password: "wrong-password", name: "Jamie Rivera" }));
    expect(response.status).toBe(401);
    expect(sessionFrom(response)).toBeNull();
  });

  it("rejects a missing name or password", async () => {
    expect((await POST(loginRequest({ password: "x" }))).status).toBe(401);
    expect((await POST(loginRequest({ name: "Jamie" }))).status).toBe(401);
  });
});
