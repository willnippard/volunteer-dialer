import { beforeEach, describe, expect, it, vi } from "vitest";

const maybeSingle = vi.fn();
const eqForSelect = vi.fn();
const select = vi.fn();
const eqForUpdate = vi.fn();
const update = vi.fn();
const from = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ from }),
}));

// Imported after the mock above is registered so the repository's
// `createAdminSupabaseClient()` call picks up the mocked client.
const { SupabaseStaffRepository, normalizeStaffName } = await import("@/lib/auth/staff");

const staffRow = {
  id: "admin-1",
  name: "Will",
  password_hash: "scrypt:aa:bb",
  is_super_admin: true,
  must_change_password: false,
};

const expectedStaff = {
  id: "admin-1",
  name: "Will",
  passwordHash: "scrypt:aa:bb",
  isSuperAdmin: true,
  mustChangePassword: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  from.mockReturnValue({ select, update });
  select.mockReturnValue({ eq: eqForSelect });
  eqForSelect.mockReturnValue({ maybeSingle });
  update.mockReturnValue({ eq: eqForUpdate });
});

describe("normalizeStaffName", () => {
  it("trims and lowercases, matching the name_normalized column", () => {
    expect(normalizeStaffName("  WiLL  ")).toBe("will");
  });
});

describe("SupabaseStaffRepository.findByName", () => {
  it("looks up by normalized (trimmed, lowercased) name", async () => {
    maybeSingle.mockResolvedValue({ data: staffRow, error: null });

    const result = await new SupabaseStaffRepository().findByName("  WILL  ");

    expect(from).toHaveBeenCalledWith("admins");
    expect(eqForSelect).toHaveBeenCalledWith("name_normalized", "will");
    expect(result).toEqual(expectedStaff);
  });

  it("returns null when no staff member matches", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });

    expect(await new SupabaseStaffRepository().findByName("Nobody")).toBeNull();
  });

  it("returns null for a blank name without querying the database", async () => {
    expect(await new SupabaseStaffRepository().findByName("   ")).toBeNull();
    expect(from).not.toHaveBeenCalled();
  });

  it("throws when the database returns an error", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: { message: "boom" } });

    await expect(new SupabaseStaffRepository().findByName("Will")).rejects.toThrow(
      "Failed to look up staff: boom",
    );
  });
});

describe("SupabaseStaffRepository.findById", () => {
  it("looks up by id and maps the row", async () => {
    maybeSingle.mockResolvedValue({ data: staffRow, error: null });

    const result = await new SupabaseStaffRepository().findById("admin-1");

    expect(eqForSelect).toHaveBeenCalledWith("id", "admin-1");
    expect(result).toEqual(expectedStaff);
  });

  it("returns null when no row matches", async () => {
    maybeSingle.mockResolvedValue({ data: null, error: null });

    expect(await new SupabaseStaffRepository().findById("nope")).toBeNull();
  });
});

describe("SupabaseStaffRepository.updatePassword", () => {
  it("updates the hash and clears the must-change-password flag", async () => {
    eqForUpdate.mockResolvedValue({ error: null });

    await new SupabaseStaffRepository().updatePassword("admin-1", "scrypt:cc:dd");

    expect(update).toHaveBeenCalledWith({ password_hash: "scrypt:cc:dd", must_change_password: false });
    expect(eqForUpdate).toHaveBeenCalledWith("id", "admin-1");
  });

  it("throws when the database returns an error", async () => {
    eqForUpdate.mockResolvedValue({ error: { message: "boom" } });

    await expect(new SupabaseStaffRepository().updatePassword("admin-1", "scrypt:cc:dd")).rejects.toThrow(
      "Failed to update password: boom",
    );
  });
});
