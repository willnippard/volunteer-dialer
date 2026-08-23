import { beforeEach, describe, expect, it, vi } from "vitest";

const maybeSingle = vi.fn();
const eqForSelect = vi.fn();
const select = vi.fn();
const eqForUpdate = vi.fn();
const update = vi.fn();
const order = vi.fn();
const from = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ from }),
}));

// findAdminByName/updateAdminPassword/etc. must be imported after the mock
// above is registered so their module-level `createAdminSupabaseClient()`
// call picks up the mocked client.
const { findAdminByName, updateAdminPassword, listAdmins, promoteToSuperAdmin, resolveAdminActor } =
  await import("@/lib/auth/admins");
const { AuthorizationError } = await import("@/lib/auth/session");

beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue({ select, update });
  select.mockReturnValue({ eq: eqForSelect, order });
  eqForSelect.mockReturnValue({ maybeSingle });
  update.mockReturnValue({ eq: eqForUpdate });
});

describe("findAdminByName", () => {
  it("looks up by normalized (trimmed, lowercased) name", async () => {
    maybeSingle.mockResolvedValue({
      data: { id: "admin-1", name: "Will", password_hash: "scrypt:aa:bb", is_super_admin: true },
      error: null,
    });

    const result = await findAdminByName("  WILL  ");

    expect(from).toHaveBeenCalledWith("admins");
    expect(eqForSelect).toHaveBeenCalledWith("name_normalized", "will");
    expect(result).toEqual({
      id: "admin-1",
      name: "Will",
      passwordHash: "scrypt:aa:bb",
      isSuperAdmin: true,
    });
  });

  it("returns null when no admin matches", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });

    expect(await findAdminByName("Nobody")).toBeNull();
  });

  it("returns null for a blank name without querying the database", async () => {
    expect(await findAdminByName("   ")).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });

  it("throws when the database returns an error", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: { message: "boom" } });

    await expect(findAdminByName("Will")).rejects.toThrow("Failed to look up admin: boom");
  });
});

describe("updateAdminPassword", () => {
  it("updates the password hash for the given admin id", async () => {
    eqForUpdate.mockResolvedValue({ error: null });

    await updateAdminPassword("admin-1", "scrypt:cc:dd");

    expect(update).toHaveBeenCalledWith({ password_hash: "scrypt:cc:dd" });
    expect(eqForUpdate).toHaveBeenCalledWith("id", "admin-1");
  });

  it("throws when the database returns an error", async () => {
    eqForUpdate.mockResolvedValue({ error: { message: "boom" } });

    await expect(updateAdminPassword("admin-1", "scrypt:cc:dd")).rejects.toThrow(
      "Failed to update admin password: boom",
    );
  });
});

describe("listAdmins", () => {
  it("lists all admins ordered by name", async () => {
    order.mockResolvedValue({
      data: [
        { id: "admin-1", name: "Ana" },
        { id: "admin-2", name: "Will" },
      ],
      error: null,
    });

    const result = await listAdmins();

    expect(from).toHaveBeenCalledWith("admins");
    expect(select).toHaveBeenCalledWith("id, name");
    expect(order).toHaveBeenCalledWith("name");
    expect(result).toEqual([
      { id: "admin-1", name: "Ana" },
      { id: "admin-2", name: "Will" },
    ]);
  });

  it("throws when the database returns an error", async () => {
    order.mockResolvedValue({ data: null, error: { message: "boom" } });

    await expect(listAdmins()).rejects.toThrow("Failed to list admins: boom");
  });
});

describe("promoteToSuperAdmin", () => {
  it("sets is_super_admin true for the given admin id", async () => {
    eqForUpdate.mockResolvedValue({ error: null });

    await promoteToSuperAdmin("admin-1");

    expect(update).toHaveBeenCalledWith({ is_super_admin: true });
    expect(eqForUpdate).toHaveBeenCalledWith("id", "admin-1");
  });

  it("throws when the database returns an error", async () => {
    eqForUpdate.mockResolvedValue({ error: { message: "boom" } });

    await expect(promoteToSuperAdmin("admin-1")).rejects.toThrow("Failed to promote admin: boom");
  });
});

describe("resolveAdminActor", () => {
  it("returns the actor's admin id, name, and super-admin flag for an admin session", async () => {
    maybeSingle.mockResolvedValue({
      data: { id: "admin-1", name: "Will", password_hash: "scrypt:aa:bb", is_super_admin: true },
      error: null,
    });

    const result = await resolveAdminActor({
      id: "session-1",
      name: "Will",
      role: "admin",
      campaignId: null,
    });

    expect(result).toEqual({ id: "admin-1", name: "Will", isSuperAdmin: true });
  });

  it("throws AuthorizationError for a volunteer session", async () => {
    await expect(
      resolveAdminActor({ id: "session-1", name: "Jamie", role: "volunteer", campaignId: "campaign-1" }),
    ).rejects.toBeInstanceOf(AuthorizationError);
    expect(from).not.toHaveBeenCalled();
  });

  it("throws AuthorizationError when the session's name no longer matches an admin row", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });

    await expect(
      resolveAdminActor({ id: "session-1", name: "Ghost", role: "admin", campaignId: null }),
    ).rejects.toBeInstanceOf(AuthorizationError);
  });
});
