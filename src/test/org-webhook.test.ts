import twilio from "twilio";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const DEFAULT_ORG = "33333333-3333-4333-8333-333333333333";
const tokens: Record<string, string> = { [ORG_A]: "token-a", [ORG_B]: "token-b", [DEFAULT_ORG]: "token-default" };

vi.mock("@/lib/organizations/credentials", () => ({
  getDefaultOrganizationId: async () => DEFAULT_ORG,
  getTwilioCredentials: async (orgId: string) => ({ authToken: tokens[orgId] }),
}));

const { validateOrgWebhook } = await import("@/lib/twilio/validate-webhook");
const { webhookUrl } = await import("@/lib/twilio/client");

const publicUrl = "https://dial.example.ca";
const body = { CallSid: "CAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", CallStatus: "completed" };

// Signs the request the way Twilio would: with the auth token of the
// subaccount that made the call, over the public URL including its query.
function signedRequest(pathAndQuery: string, signingToken: string) {
  const signature = twilio.getExpectedTwilioSignature(signingToken, `${publicUrl}${pathAndQuery}`, body);
  return new Request(`http://localhost:3000${pathAndQuery}`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "X-Twilio-Signature": signature },
    body: new URLSearchParams(body),
  });
}

describe("validateOrgWebhook", () => {
  beforeEach(() => {
    vi.stubEnv("APP_BASE_URL", publicUrl);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pk");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sk");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("accepts a webhook signed by the organization the URL names", async () => {
    const result = await validateOrgWebhook(signedRequest(`/api/twilio/status?org=${ORG_A}&session=s1`, "token-a"));
    expect(result.orgId).toBe(ORG_A);
    expect(result.form.get("CallStatus")).toBe("completed");
  });

  it("rejects a webhook signed by a different organization's subaccount", async () => {
    await expect(
      validateOrgWebhook(signedRequest(`/api/twilio/status?org=${ORG_A}&session=s1`, "token-b")),
    ).rejects.toThrow();
  });

  it("rejects a request that renames the organization after signing", async () => {
    const signed = signedRequest(`/api/twilio/status?org=${ORG_A}&session=s1`, "token-a");
    const moved = new Request(`http://localhost:3000/api/twilio/status?org=${ORG_B}&session=s1`, {
      method: "POST",
      headers: signed.headers,
      body: new URLSearchParams(body),
    });
    await expect(validateOrgWebhook(moved)).rejects.toThrow();
  });

  it("treats a URL with no organization as the default organization's", async () => {
    const result = await validateOrgWebhook(signedRequest("/api/twilio/browser", "token-default"));
    expect(result.orgId).toBe(DEFAULT_ORG);
  });

  it("rejects an organization that isn't an id at all", async () => {
    await expect(validateOrgWebhook(signedRequest("/api/twilio/status?org=../../x", "token-a"))).rejects.toThrow(
      "Invalid organization",
    );
  });
});

describe("webhookUrl", () => {
  beforeEach(() => {
    vi.stubEnv("APP_BASE_URL", publicUrl);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pk");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "sk");
  });

  afterEach(() => vi.unstubAllEnvs());

  it("names the organization on every URL handed to Twilio", () => {
    expect(webhookUrl("/api/twilio/status", ORG_A, { session: "abc+1" })).toBe(
      `${publicUrl}/api/twilio/status?org=${ORG_A}&session=abc%2B1`,
    );
  });
});
