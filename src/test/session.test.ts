import { describe, expect, it } from "vitest";
import { signSessionToken, verifySessionToken } from "@/lib/auth/session";

const secret = "test-secret";
const campaignId = "55555555-5555-4555-8555-555555555555";

describe("session token", () => {
  it("round-trips a session id, name, role, and campaign id for a volunteer", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );

    expect(verifySessionToken(secret, token)).toEqual({
      sessionId,
      name: "Jamie Rivera",
      role: "volunteer",
      campaignId,
    });
  });

  it("round-trips an admin role with a null campaign id", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Will", "admin", null, Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toEqual({
      sessionId,
      name: "Will",
      role: "admin",
      campaignId: null,
    });
  });

  it("round-trips a name containing special characters", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "O'Brien & Co.",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );

    expect(verifySessionToken(secret, token)).toEqual({
      sessionId,
      name: "O'Brien & Co.",
      role: "volunteer",
      campaignId,
    });
  });

  it("rejects a volunteer token with no campaign id", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Jamie Rivera", "volunteer", null, Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects an admin token that carries a campaign id", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(secret, sessionId, "Will", "admin", campaignId, Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects a token whose signature was tampered with", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.${parts[2]}.${parts[3]}.${parts[4]}.deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef`;

    expect(verifySessionToken(secret, tampered)).toBeNull();
  });

  it("rejects a token with a tampered role", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.admin.${parts[3]}.${parts[4]}.${parts[5]}`;

    expect(verifySessionToken(secret, tampered)).toBeNull();
  });

  it("rejects a token with an invalid role", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );
    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]}.superadmin.${parts[3]}.${parts[4]}.${parts[5]}`;

    expect(verifySessionToken(secret, tampered)).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() + 1000,
    );

    expect(verifySessionToken("other-secret", token)).toBeNull();
  });

  it("rejects an expired token", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const token = signSessionToken(
      secret,
      sessionId,
      "Jamie Rivera",
      "volunteer",
      campaignId,
      Date.now() - 1000,
    );

    expect(verifySessionToken(secret, token)).toBeNull();
  });

  it("rejects a malformed token", () => {
    expect(verifySessionToken(secret, "not-a-real-token")).toBeNull();
  });

  it("rejects a token in the old (pre-campaign) five-part format", () => {
    const sessionId = "11111111-1111-4111-8111-111111111111";
    const payload = `${sessionId}.Jamie%20Rivera.volunteer.${Date.now() + 1000}`;
    expect(verifySessionToken(secret, `${payload}.deadbeef`)).toBeNull();
  });
});

describe("event check-in session", () => {
  const sessionId = "22222222-2222-4222-8222-222222222222";

  it("round-trips a door-staff session with no campaign", () => {
    const token = signSessionToken(secret, sessionId, "Samm", "event", null, Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toEqual({
      sessionId,
      name: "Samm",
      role: "event",
      campaignId: null,
    });
  });

  it("rejects an event token that smuggles in a campaign id", () => {
    // Door staff have no campaign, so a token carrying one has been tampered
    // with -- the same invariant admin sessions are held to.
    const token = signSessionToken(secret, sessionId, "Samm", "event", campaignId, Date.now() + 1000);

    expect(verifySessionToken(secret, token)).toBeNull();
  });
});
