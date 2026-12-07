import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { signSessionToken, verifySessionToken } from "@/lib/auth/session";

const secret = "test-secret";
const sessionId = "11111111-1111-4111-8111-111111111111";
const staffId = "22222222-2222-4222-8222-222222222222";
const volunteerId = "33333333-3333-4333-8333-333333333333";
const orgId = "44444444-4444-4444-8444-444444444444";
const campaignId = "55555555-5555-4555-8555-555555555555";
const later = () => Date.now() + 60_000;

// Builds a correctly signed token from raw fields, so the tests can check
// that verification rejects shapes the typed signer would never produce.
function forge(fields: string[], key = secret): string {
  const payload = fields.map((field) => encodeURIComponent(field).replace(/\./g, "%2E")).join(".");
  return `${payload}.${createHmac("sha256", key).update(payload).digest("hex")}`;
}

describe("session token", () => {
  it("round-trips a staff session", () => {
    const token = signSessionToken(secret, sessionId, { role: "staff", staffId, orgId, name: "Will" }, later());
    expect(verifySessionToken(secret, token)).toEqual({ id: sessionId, role: "staff", staffId, orgId, name: "Will" });
  });

  it("round-trips a volunteer session", () => {
    const token = signSessionToken(
      secret,
      sessionId,
      { role: "volunteer", volunteerId, campaignId, orgId, name: "Jamie Rivera" },
      later(),
    );
    expect(verifySessionToken(secret, token)).toEqual({
      id: sessionId,
      role: "volunteer",
      volunteerId,
      campaignId,
      orgId,
      name: "Jamie Rivera",
    });
  });

  it("round-trips a door-staff session", () => {
    const token = signSessionToken(secret, sessionId, { role: "event", orgId, name: "Door" }, later());
    expect(verifySessionToken(secret, token)).toEqual({ id: sessionId, role: "event", orgId, name: "Door" });
  });

  it("round-trips names with dots, accents and other special characters", () => {
    for (const name of ["O'Brien & Co.", "Zoé J. Tremblay", "a.b.c", "100%"]) {
      const token = signSessionToken(secret, sessionId, { role: "staff", staffId, orgId, name }, later());
      expect(verifySessionToken(secret, token)).toMatchObject({ name });
    }
  });

  it("rejects a token whose signature was tampered with", () => {
    const token = signSessionToken(secret, sessionId, { role: "staff", staffId, orgId, name: "Will" }, later());
    const tampered = token.slice(0, -1) + (token.endsWith("0") ? "1" : "0");
    expect(verifySessionToken(secret, tampered)).toBeNull();
  });

  it("rejects a token whose organization was swapped after signing", () => {
    const token = signSessionToken(secret, sessionId, { role: "staff", staffId, orgId, name: "Will" }, later());
    const parts = token.split(".");
    parts[4] = "99999999-9999-4999-8999-999999999999";
    expect(verifySessionToken(secret, parts.join("."))).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const token = signSessionToken("other-secret", sessionId, { role: "staff", staffId, orgId, name: "Will" }, later());
    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects an expired token", () => {
    const token = signSessionToken(secret, sessionId, { role: "staff", staffId, orgId, name: "Will" }, Date.now() - 1);
    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects malformed tokens", () => {
    expect(verifySessionToken(secret, "")).toBeNull();
    expect(verifySessionToken(secret, "not.a.token")).toBeNull();
  });

  // Tokens from before organizations carried a different set of fields. They
  // must fail rather than be misread, which signs their holders out once.
  it("rejects a token in the pre-organizations format", () => {
    const payload = `${sessionId}.Will.admin..${later()}`;
    const legacy = `${payload}.${createHmac("sha256", secret).update(payload).digest("hex")}`;
    expect(verifySessionToken(secret, legacy)).toBeNull();
    expect(verifySessionToken(secret, forge(["v1", sessionId, "staff", staffId, orgId, "", "Will", String(later())]))).toBeNull();
  });

  it("rejects an unknown role even when correctly signed", () => {
    expect(verifySessionToken(secret, forge(["v2", sessionId, "admin", staffId, orgId, "", "Will", String(later())]))).toBeNull();
  });

  it("rejects a staff token with no staff id or with a campaign", () => {
    expect(verifySessionToken(secret, forge(["v2", sessionId, "staff", "", orgId, "", "Will", String(later())]))).toBeNull();
    expect(
      verifySessionToken(secret, forge(["v2", sessionId, "staff", staffId, orgId, campaignId, "Will", String(later())])),
    ).toBeNull();
  });

  it("rejects a volunteer token missing its volunteer or campaign", () => {
    expect(
      verifySessionToken(secret, forge(["v2", sessionId, "volunteer", "", orgId, campaignId, "Jamie", String(later())])),
    ).toBeNull();
    expect(
      verifySessionToken(secret, forge(["v2", sessionId, "volunteer", volunteerId, orgId, "", "Jamie", String(later())])),
    ).toBeNull();
  });

  it("rejects an event token that smuggles in a subject or campaign", () => {
    expect(
      verifySessionToken(secret, forge(["v2", sessionId, "event", staffId, orgId, "", "Door", String(later())])),
    ).toBeNull();
    expect(
      verifySessionToken(secret, forge(["v2", sessionId, "event", "", orgId, campaignId, "Door", String(later())])),
    ).toBeNull();
  });

  it("rejects any token without an organization", () => {
    expect(verifySessionToken(secret, forge(["v2", sessionId, "staff", staffId, "", "", "Will", String(later())]))).toBeNull();
  });
});
