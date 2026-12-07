import { describe, expect, it } from "vitest";
import { AdminServiceError } from "@/lib/admin-errors";
import type { StaffActor } from "@/lib/auth/actor";
import { ALL_PERMISSIONS, NO_PERMISSIONS, type Organization, type OrgRole } from "@/lib/organizations/domain";
import {
  addExistingStaff,
  addNewStaff,
  listPeople,
  removeMember,
  updateMember,
  type OrgMember,
  type PeopleRepository,
} from "@/lib/organizations/people";
import {
  createOrganization,
  renameOrganization,
  updateOrganizationIntegrations,
  type OrganizationAdminRepository,
  type OrganizationSettingsPatch,
} from "@/lib/organizations/service";

const ORG = "org-a";

function actor(overrides: Partial<StaffActor> = {}): StaffActor {
  return {
    staffId: "me",
    name: "Will",
    isSuperAdmin: false,
    mustChangePassword: false,
    orgId: ORG,
    role: "org_admin",
    permissions: ALL_PERMISSIONS,
    ...overrides,
  };
}

const superAdmin = actor({ isSuperAdmin: true });
const organizer = actor({ role: "organizer", permissions: NO_PERMISSIONS });

function organization(id: string, slug: string): Organization {
  return {
    id,
    name: slug,
    slug,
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

class FakeOrganizations implements OrganizationAdminRepository {
  orgs = [organization(ORG, "green-party")];
  patches: Array<{ id: string; patch: OrganizationSettingsPatch }> = [];
  renamed: Array<[string, string]> = [];
  async findById(id: string) {
    return this.orgs.find((org) => org.id === id) ?? null;
  }
  async findBySlug(slug: string) {
    return this.orgs.find((org) => org.slug === slug) ?? null;
  }
  async create(name: string, slug: string) {
    const created = { ...organization(`org-${this.orgs.length + 1}`, slug), name };
    this.orgs.push(created);
    return created;
  }
  async rename(id: string, name: string) {
    this.renamed.push([id, name]);
  }
  async updateSettings(id: string, patch: OrganizationSettingsPatch) {
    this.patches.push({ id, patch });
  }
}

const reject = async (promise: Promise<unknown>, code: AdminServiceError["code"]) => {
  await expect(promise).rejects.toBeInstanceOf(AdminServiceError);
  await expect(promise).rejects.toMatchObject({ code });
};

describe("organizations", () => {
  it("only lets a super admin create one, with a unique slug from its name", async () => {
    const repository = new FakeOrganizations();
    await reject(createOrganization({ name: "Green Party" }, actor(), repository), "NOT_AUTHORIZED");
    const created = await createOrganization({ name: "Green Party" }, superAdmin, repository);
    expect(created).toMatchObject({ name: "Green Party", slug: "green-party-2" });
  });

  it("lets an org admin rename their own organization but not another", async () => {
    const repository = new FakeOrganizations();
    repository.orgs.push(organization("org-b", "other"));
    await renameOrganization(ORG, "  New Name ", actor(), repository);
    expect(repository.renamed).toEqual([[ORG, "New Name"]]);
    await reject(renameOrganization("org-b", "x", actor(), repository), "NOT_AUTHORIZED");
    await reject(renameOrganization(ORG, "x", organizer, repository), "NOT_AUTHORIZED");
  });

  describe("integrations", () => {
    const encrypt = (plain: string) => `enc(${plain})`;

    it("are only a super admin's to change", async () => {
      await reject(
        updateOrganizationIntegrations(ORG, { qomonApiKey: "k" }, actor(), new FakeOrganizations(), encrypt),
        "NOT_AUTHORIZED",
      );
    });

    it("encrypt secrets, set plain fields, clear on empty, and leave the rest alone", async () => {
      const repository = new FakeOrganizations();
      await updateOrganizationIntegrations(
        ORG,
        {
          qomonApiKey: " qomon-key ",
          twilioAuthToken: "",
          twilioAccountSid: `AC${"a".repeat(32)}`,
          twilioPhoneNumber: null,
        },
        superAdmin,
        repository,
        encrypt,
      );
      expect(repository.patches).toEqual([
        {
          id: ORG,
          patch: {
            qomonApiKeyEnc: "enc(qomon-key)",
            twilioAuthTokenEnc: null,
            twilioAccountSid: `AC${"a".repeat(32)}`,
            twilioPhoneNumber: null,
          },
        },
      ]);
    });

    it("reject values in the wrong format before writing anything", async () => {
      const repository = new FakeOrganizations();
      for (const input of [
        { twilioAccountSid: "AC123" },
        { twilioApiKeySid: `AC${"a".repeat(32)}` },
        { twilioTwimlAppSid: "nope" },
        { twilioPhoneNumber: "613-555-0123" },
        { qomonBaseUrl: "http://insecure.example" },
      ]) {
        await reject(updateOrganizationIntegrations(ORG, input, superAdmin, repository, encrypt), "INVALID");
      }
      expect(repository.patches).toEqual([]);
    });

    it("write nothing when nothing changed", async () => {
      const repository = new FakeOrganizations();
      await updateOrganizationIntegrations(ORG, {}, superAdmin, repository, encrypt);
      expect(repository.patches).toEqual([]);
    });

    it("report an unknown organization", async () => {
      await reject(
        updateOrganizationIntegrations("missing", { qomonApiKey: "k" }, superAdmin, new FakeOrganizations(), encrypt),
        "NOT_FOUND",
      );
    });
  });
});

class FakePeople implements PeopleRepository {
  staff: Array<{ id: string; name: string; passwordHash: string }> = [
    { id: "me", name: "Will", passwordHash: "x" },
    { id: "pat", name: "Pat", passwordHash: "x" },
    { id: "elsewhere", name: "Robin", passwordHash: "x" },
  ];
  memberships: Array<{ staffId: string; orgId: string; role: OrgRole; permissions: typeof NO_PERMISSIONS }> = [
    { staffId: "me", orgId: ORG, role: "org_admin", permissions: ALL_PERMISSIONS },
    { staffId: "pat", orgId: ORG, role: "organizer", permissions: NO_PERMISSIONS },
    { staffId: "elsewhere", orgId: "org-b", role: "org_admin", permissions: ALL_PERMISSIONS },
  ];
  async listMembers(orgId: string): Promise<OrgMember[]> {
    return this.memberships
      .filter((m) => m.orgId === orgId)
      .map((m) => ({
        staffId: m.staffId,
        name: this.staff.find((s) => s.id === m.staffId)!.name,
        role: m.role,
        permissions: m.permissions,
        mustChangePassword: false,
        isSuperAdmin: false,
      }));
  }
  async findStaffByName(name: string) {
    return this.staff.find((s) => s.name.toLowerCase() === name.trim().toLowerCase()) ?? null;
  }
  async createStaff(name: string, passwordHash: string) {
    const created = { id: `staff-${this.staff.length}`, name, passwordHash };
    this.staff.push(created);
    return created;
  }
  async findMembership(staffId: string, orgId: string) {
    return this.memberships.find((m) => m.staffId === staffId && m.orgId === orgId) ?? null;
  }
  async addMembership(staffId: string, orgId: string, role: OrgRole, permissions: typeof NO_PERMISSIONS) {
    this.memberships.push({ staffId, orgId, role, permissions });
  }
  async updateMembership(staffId: string, orgId: string, role: OrgRole, permissions: typeof NO_PERMISSIONS) {
    const membership = await this.findMembership(staffId, orgId);
    Object.assign(membership!, { role, permissions });
  }
  async removeMembership(staffId: string, orgId: string) {
    this.memberships = this.memberships.filter((m) => !(m.staffId === staffId && m.orgId === orgId));
  }
  async countOrgAdmins(orgId: string) {
    return this.memberships.filter((m) => m.orgId === orgId && m.role === "org_admin").length;
  }
}

const hash = async (password: string) => `hashed(${password})`;

describe("people", () => {
  it("are an org admin's to manage", async () => {
    const repository = new FakePeople();
    await reject(listPeople(organizer, repository), "NOT_AUTHORIZED");
    await reject(
      addNewStaff({ name: "New", temporaryPassword: "temporary-pw", role: "organizer" }, organizer, repository, hash),
      "NOT_AUTHORIZED",
    );
    expect((await listPeople(actor(), repository)).map((p) => p.name)).toEqual(["Will", "Pat"]);
  });

  it("adds someone new with a hashed temporary password as an organizer with only the permissions given", async () => {
    const repository = new FakePeople();
    const added = await addNewStaff(
      {
        name: "  Jordan   Park ",
        temporaryPassword: "temporary-pw",
        role: "organizer",
        permissions: { phonebank_settings: true },
      },
      actor(),
      repository,
      hash,
    );
    expect(added).toMatchObject({ name: "Jordan Park", role: "organizer", mustChangePassword: true });
    expect(repository.staff.at(-1)).toMatchObject({ name: "Jordan Park", passwordHash: "hashed(temporary-pw)" });
    expect(repository.memberships.at(-1)).toMatchObject({
      orgId: ORG,
      permissions: { ...NO_PERMISSIONS, phonebank_settings: true },
    });
  });

  it("refuses a name someone already signs in with, anywhere on the platform", async () => {
    await reject(
      addNewStaff({ name: "robin", temporaryPassword: "temporary-pw", role: "organizer" }, actor(), new FakePeople(), hash),
      "CONFLICT",
    );
  });

  it("requires a temporary password long enough and a real role", async () => {
    const repository = new FakePeople();
    await reject(addNewStaff({ name: "X", temporaryPassword: "short", role: "organizer" }, actor(), repository, hash), "INVALID");
    await reject(addNewStaff({ name: "X", temporaryPassword: "long-enough", role: "owner" }, actor(), repository, hash), "INVALID");
  });

  it("adds an existing staff member from another organization by name, once", async () => {
    const repository = new FakePeople();
    await addExistingStaff({ name: "Robin", role: "organizer" }, actor(), repository);
    expect(await repository.findMembership("elsewhere", ORG)).toMatchObject({ role: "organizer" });
    await reject(addExistingStaff({ name: "Robin", role: "organizer" }, actor(), repository), "CONFLICT");
    await reject(addExistingStaff({ name: "Nobody", role: "organizer" }, actor(), repository), "NOT_FOUND");
  });

  it("changes an organizer's permissions and makes an org admin hold them all", async () => {
    const repository = new FakePeople();
    await updateMember("pat", { role: "organizer", permissions: { phonebank_launch: true } }, actor(), repository);
    expect((await repository.findMembership("pat", ORG))?.permissions).toEqual({ ...NO_PERMISSIONS, phonebank_launch: true });
    await updateMember("pat", { role: "org_admin" }, actor(), repository);
    expect(await repository.findMembership("pat", ORG)).toMatchObject({ role: "org_admin", permissions: ALL_PERMISSIONS });
  });

  it("never leaves an organization without an org admin", async () => {
    const repository = new FakePeople();
    await reject(updateMember("me", { role: "organizer" }, actor(), repository), "CONFLICT");
    await reject(removeMember("me", actor(), repository), "CONFLICT");
    // With a second org admin, the first can step down.
    await updateMember("pat", { role: "org_admin" }, actor(), repository);
    await removeMember("me", actor(), repository);
    expect(await repository.findMembership("me", ORG)).toBeNull();
  });

  it("can't reach someone in another organization", async () => {
    const repository = new FakePeople();
    await reject(updateMember("elsewhere", { role: "organizer" }, actor(), repository), "NOT_FOUND");
    await reject(removeMember("elsewhere", actor(), repository), "NOT_FOUND");
  });
});
