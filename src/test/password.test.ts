import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "@/lib/auth/password";

describe("password hashing", () => {
  it("round-trips a correct password", async () => {
    const hash = await hashPassword("smallcat");
    expect(await verifyPassword("smallcat", hash)).toBe(true);
  });

  it("rejects an incorrect password", async () => {
    const hash = await hashPassword("smallcat");
    expect(await verifyPassword("wrong-password", hash)).toBe(false);
  });

  it("produces a different hash (and salt) for the same password on repeat calls", async () => {
    const first = await hashPassword("smallcat");
    const second = await hashPassword("smallcat");
    expect(first).not.toBe(second);
    expect(await verifyPassword("smallcat", first)).toBe(true);
    expect(await verifyPassword("smallcat", second)).toBe(true);
  });

  it("rejects a malformed stored hash", async () => {
    expect(await verifyPassword("smallcat", "not-a-real-hash")).toBe(false);
    expect(await verifyPassword("smallcat", "scrypt:onlyonepart")).toBe(false);
    expect(await verifyPassword("smallcat", "bcrypt:aa:bb")).toBe(false);
  });

  it("rejects a stored hash with non-hex salt/hash segments", async () => {
    expect(await verifyPassword("smallcat", "scrypt:zz:zz")).toBe(false);
  });
});
