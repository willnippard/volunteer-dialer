import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Organizations' Qomon and Twilio secrets are stored encrypted, so a database
// dump or a leaked service-role key alone doesn't hand out every
// organization's CRM and phone account. AES-256-GCM with a key that lives only
// in the deployment's environment (ORG_SECRETS_KEY, 32 random bytes as hex).
//
// Stored format: v1:<iv hex>:<auth tag hex>:<ciphertext hex>. The version
// prefix leaves room to rotate the scheme without guessing at old values.

const VERSION = "v1";
const IV_BYTES = 12;

export class SecretsKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SecretsKeyError";
  }
}

export function parseSecretsKey(hex: string | undefined): Buffer {
  const trimmed = hex?.trim() ?? "";
  if (!/^[0-9a-f]{64}$/i.test(trimmed)) {
    throw new SecretsKeyError(
      "ORG_SECRETS_KEY must be 32 random bytes as 64 hex characters (openssl rand -hex 32).",
    );
  }
  return Buffer.from(trimmed, "hex");
}

export function getSecretsKey(): Buffer {
  return parseSecretsKey(process.env.ORG_SECRETS_KEY);
}

export function encryptSecret(plaintext: string, key: Buffer = getSecretsKey()): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("hex"), tag.toString("hex"), ciphertext.toString("hex")].join(":");
}

// Throws on a wrong key or any tampering -- GCM's tag check fails -- rather
// than returning garbage that would then be sent to Qomon or Twilio.
export function decryptSecret(stored: string, key: Buffer = getSecretsKey()): string {
  const [version, ivHex, tagHex, ciphertextHex] = stored.split(":");
  if (version !== VERSION || !ivHex || !tagHex || ciphertextHex === undefined) {
    throw new Error("Unrecognized encrypted secret format");
  }
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, "hex")),
    decipher.final(),
  ]).toString("utf8");
}

// What the admin UI shows for a secret that is set: never the value, only
// enough of its end to tell two keys apart.
export function secretHint(plaintext: string): string {
  return plaintext.length <= 4 ? "set" : `set · ends in …${plaintext.slice(-4)}`;
}
