import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  parseSecretsKey,
  secretHint,
  SecretsKeyError,
} from "@/lib/organizations/secrets";

const key = parseSecretsKey("11".repeat(32));
const otherKey = parseSecretsKey("22".repeat(32));

describe("organization secrets", () => {
  it("round-trips a secret", () => {
    const stored = encryptSecret("qomon-key-abc123", key);
    expect(stored.startsWith("v1:")).toBe(true);
    expect(stored).not.toContain("qomon-key-abc123");
    expect(decryptSecret(stored, key)).toBe("qomon-key-abc123");
  });

  it("encrypts the same value differently each time", () => {
    expect(encryptSecret("same", key)).not.toBe(encryptSecret("same", key));
  });

  it("refuses to decrypt with the wrong key", () => {
    const stored = encryptSecret("secret", key);
    expect(() => decryptSecret(stored, otherKey)).toThrow();
  });

  it("refuses a tampered ciphertext", () => {
    const [version, iv, tag, ciphertext] = encryptSecret("secret", key).split(":");
    const flipped = (parseInt(ciphertext.slice(0, 2), 16) ^ 1).toString(16).padStart(2, "0");
    expect(() => decryptSecret([version, iv, tag, flipped + ciphertext.slice(2)].join(":"), key)).toThrow();
  });

  it("refuses a value that isn't in the stored format", () => {
    expect(() => decryptSecret("plaintext-key", key)).toThrow("Unrecognized");
  });

  it("requires a 32-byte hex key", () => {
    expect(() => parseSecretsKey(undefined)).toThrow(SecretsKeyError);
    expect(() => parseSecretsKey("abc")).toThrow(SecretsKeyError);
    expect(() => parseSecretsKey("zz".repeat(32))).toThrow(SecretsKeyError);
  });

  it("hints at a secret without revealing it", () => {
    expect(secretHint("example-api-key-1234")).toBe("set · ends in …1234");
    expect(secretHint("abc")).toBe("set");
  });
});
