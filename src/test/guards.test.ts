import { describe, expect, it } from "vitest";
import {
  assertOrgAdmin,
  assertPermission,
  assertSuperAdmin,
  hasPermission,
  resolveStaffActor,
} from "@/lib/auth/guards";
import { resolveVolunteerContext, volunteerRef } from "@/phonebank/lib/guards";
import { AuthorizationError, ForbiddenError, type StaffSession, type VolunteerSession } from "@/lib/auth/session";
import type { StaffMember, StaffRepository } from "@/lib/auth/staff";
import type { Campaign } from "@/phonebank/lib/campaigns/domain";
import type { CampaignRepository } from "@/phonebank/lib/campaigns/service";
import { NO_PERMISSIONS, type Membership, type Organization } from "@/lib/organizations/domain";
import type { OrganizationRepository } from "@/lib/organizations/supabase-repository";
import { FakeVolunteerRepository } from "@/test/fake-volunteer-repository";

const ORG = "11111111-1111-4111-8111-111111111111";
const OTHER_ORG = "22222222-2222-4222-8222-222222222222";

function staffMember(overrides: Partial<StaffMember> = {}): StaffMember {
  return { id: "staff-1", name: "Pat", passwordHash: "x", isSuperAdmin: false, mustChangePassword: false, ...overrides };
}

function organization(id: string): Organization {
  return {
    id,
    name: id,
    slug: id,
    isDefault: false,
    qomonBaseUrl: null,
    twilioAccountSid: null,
    twilioApiKeySid: null,
    twilioTwimlAppSid: null,
    twilioPhoneNumber: null,
    qomonApiKeySet: false,
    twilioAuthTokenSet: false,
    twilioApiKeySecretSet: false,
  };
}

function staffDeps(member: StaffMember | null, memberships: Membership[], orgs = [ORG, OTHER_ORG]) {
  const staff: StaffRepository = {
    findByName: async () => member,
    findById: async (id) => (member?.id === id ? member : null),
    updatePassword: async () => {},
    updateName: async () => {},
  };
  const organizations: OrganizationRepository = {
    findById: async (id) => (orgs.includes(id) ? organization(id) : null),
    findDefault: async () => organization(ORG),
    findBySlug: async () => null,
    listAll: async () => orgs.map(organization),
    findMembership: async (staffId, orgId) =>
      memberships.find((m) => m.staffId === staffId && m.orgId === orgId) ?? null,
    listMemberships: async (staffId) => memberships.filter((m) => m.staffId === staffId),
  };
  return { staff, organizations };
}

const session = (orgId = ORG): StaffSession => ({ id: "s", role: "staff", staffId: "staff-1", orgId, name: "Pat" });

describe("resolveStaffActor", () => {
  it("gives an org admin every permission", async () => {
    const actor = await resolveStaffActor(
      session(),
      staffDeps(staffMember(), [{ staffId: "staff-1", orgId: ORG, role: "org_admin", permissions: NO_PERMISSIONS }]),
    );
    expect(actor.role).toBe("org_admin");
    expect(Object.values(actor.permissions).every(Boolean)).toBe(true);
  });

  it("gives an organizer exactly the permissions granted", async () => {
    const actor = await resolveStaffActor(
      session(),
      staffDeps(staffMember(), [
        {
          staffId: "staff-1",
          orgId: ORG,
          role: "organizer",
          permissions: { ...NO_PERMISSIONS, phonebank_settings: true },
        },
      ]),
    );
    expect(hasPermission(actor, "phonebank_settings")).toBe(true);
    expect(hasPermission(actor, "phonebank_launch")).toBe(false);
    expect(hasPermission(actor, "texting_send")).toBe(false);
  });

  it("refuses an organization the staff member doesn't belong to", async () => {
    await expect(
      resolveStaffActor(
        session(OTHER_ORG),
        staffDeps(staffMember(), [{ staffId: "staff-1", orgId: ORG, role: "org_admin", permissions: NO_PERMISSIONS }]),
      ),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("stops a staff member removed from the organization on their next request", async () => {
    await expect(resolveStaffActor(session(), staffDeps(staffMember(), []))).rejects.toThrow(
      "no longer a member",
    );
  });

  it("refuses a deleted account", async () => {
    await expect(resolveStaffActor(session(), staffDeps(null, []))).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("lets a super admin act as org admin in any organization that exists", async () => {
    const actor = await resolveStaffActor(session(OTHER_ORG), staffDeps(staffMember({ isSuperAdmin: true }), []));
    expect(actor).toMatchObject({ role: "org_admin", orgId: OTHER_ORG, isSuperAdmin: true });
  });

  it("doesn't let a super admin into an organization that doesn't exist", async () => {
    await expect(
      resolveStaffActor(session(OTHER_ORG), staffDeps(staffMember({ isSuperAdmin: true }), [], [ORG])),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("carries the must-change-password flag through", async () => {
    const actor = await resolveStaffActor(
      session(),
      staffDeps(staffMember({ mustChangePassword: true }), [
        { staffId: "staff-1", orgId: ORG, role: "organizer", permissions: NO_PERMISSIONS },
      ]),
    );
    expect(actor.mustChangePassword).toBe(true);
  });
});

describe("assertions", () => {
  const organizer = {
    staffId: "s",
    name: "Pat",
    isSuperAdmin: false,
    mustChangePassword: false,
    orgId: ORG,
    role: "organizer" as const,
    permissions: NO_PERMISSIONS,
  };

  it("names the missing permission", () => {
    expect(() => assertPermission(organizer, "phonebank_launch")).toThrow(/phone bank launch/);
    expect(() => assertPermission(organizer, "phonebank_launch")).toThrow(ForbiddenError);
  });

  it("reserves org-admin and super-admin actions", () => {
    expect(() => assertOrgAdmin(organizer)).toThrow(ForbiddenError);
    expect(() => assertSuperAdmin({ ...organizer, role: "org_admin" })).toThrow(ForbiddenError);
    expect(() => assertOrgAdmin({ ...organizer, role: "org_admin" })).not.toThrow();
  });
});

function campaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    id: "camp-1",
    orgId: ORG,
    name: "Prairies",
    slug: "prairies",
    callScript: "",
    isActive: true,
    prioritizeDonors: false,
    deprioritizeMembers: false,
    repeatContacts: false,
    syncToQomon: true,
    callbacksEnabled: false,
    requireRoster: false,
    simulateCalls: false,
    createdAt: "",
    updatedAt: "",
    ...overrides,
  };
}

function campaignRepository(found: Campaign | null): CampaignRepository {
  return { findById: async () => found } as unknown as CampaignRepository;
}

describe("resolveVolunteerContext", () => {
  function setup(campaignOverrides: Partial<Campaign> = {}) {
    const volunteers = new FakeVolunteerRepository();
    const volunteer = volunteers.add(ORG, "Samantha Lee", "samantha lee");
    const volunteerSession: VolunteerSession = {
      id: "s",
      role: "volunteer",
      volunteerId: volunteer.id,
      campaignId: "camp-1",
      orgId: ORG,
      name: "Samantha Lee",
    };
    return { volunteers, volunteer, volunteerSession, campaigns: campaignRepository(campaign(campaignOverrides)) };
  }

  it("resolves an open campaign", async () => {
    const { volunteers, volunteer, volunteerSession, campaigns } = setup();
    const context = await resolveVolunteerContext(volunteerSession, { volunteers, campaigns });
    expect(volunteerRef(context)).toEqual({
      orgId: ORG,
      campaignId: "camp-1",
      volunteerId: volunteer.id,
      volunteerName: "Samantha Lee",
    });
  });

  it("follows a merge to the volunteer it points at, and uses their current name", async () => {
    const { volunteers, volunteer, volunteerSession, campaigns } = setup();
    const kept = volunteers.add(ORG, "Sam Lee", "sam lee");
    volunteer.mergedIntoId = kept.id;
    const context = await resolveVolunteerContext(volunteerSession, { volunteers, campaigns });
    expect(volunteerRef(context)).toMatchObject({ volunteerId: kept.id, volunteerName: "Sam Lee" });
  });

  it("stops a volunteer once the campaign is closed", async () => {
    const { volunteers, volunteerSession, campaigns } = setup({ isActive: false });
    await expect(resolveVolunteerContext(volunteerSession, { volunteers, campaigns })).rejects.toThrow("closed");
  });

  it("stops a volunteer taken off a roster campaign's roster", async () => {
    const { volunteers, volunteerSession, campaigns } = setup({ requireRoster: true });
    await expect(resolveVolunteerContext(volunteerSession, { volunteers, campaigns })).rejects.toThrow("roster");
  });

  it("lets a rostered volunteer into a roster campaign", async () => {
    const { volunteers, volunteer, volunteerSession, campaigns } = setup({ requireRoster: true });
    await volunteers.addToRoster("camp-1", volunteer.id, "staff-1");
    await expect(resolveVolunteerContext(volunteerSession, { volunteers, campaigns })).resolves.toBeTruthy();
  });

  it("refuses a campaign that has moved to another organization", async () => {
    const { volunteers, volunteerSession } = setup();
    await expect(
      resolveVolunteerContext(volunteerSession, {
        volunteers,
        campaigns: campaignRepository(campaign({ orgId: OTHER_ORG })),
      }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });

  it("refuses a volunteer from another organization", async () => {
    const { volunteers, volunteerSession, campaigns } = setup();
    const outsider = volunteers.add(OTHER_ORG, "Outsider", "outsider");
    await expect(
      resolveVolunteerContext({ ...volunteerSession, volunteerId: outsider.id }, { volunteers, campaigns }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });
});
