import { getRedirectUrl, unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildRedirects } from "@/lib/redirects";

const SUITE = "https://www.example.ca";
const PHONEBANK = "https://phonebank.example.ca";
const VERCEL = "https://volunteer-dialer.vercel.app";

async function destinationFor(url: string): Promise<string | null> {
  const response = await unstable_getResponseFromNextConfig({
    url,
    headers: { host: new URL(url).host },
    nextConfig: { redirects: async () => buildRedirects() },
  });
  return getRedirectUrl(response);
}

describe("redirects with one address", () => {
  beforeEach(() => {
    vi.stubEnv("SUITE_ORIGIN", "");
    vi.stubEnv("PHONEBANK_ORIGIN", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("only moves the old admin campaign links", async () => {
    expect(buildRedirects()).toHaveLength(2);
    expect(await destinationFor(`${SUITE}/admin/campaigns/abc`)).toBe(`${SUITE}/campaigns/abc`);
    expect(await destinationFor(`${SUITE}/admin?tab=create`)).toBe(`${SUITE}/campaigns?tab=create`);
    expect(await destinationFor(`${SUITE}/dialer`)).toBeNull();
  });
});

describe("redirects with separate addresses", () => {
  beforeEach(() => {
    vi.stubEnv("SUITE_ORIGIN", SUITE);
    vi.stubEnv("PHONEBANK_ORIGIN", PHONEBANK);
  });
  afterEach(() => vi.unstubAllEnvs());

  const phonebankPages = ["/dialer", "/welcome", "/tutorial", "/tutorial/2", "/test-setup", "/campaigns", "/campaigns/abc"];
  const suitePages = ["/admin", "/admin?tab=people", "/platform", "/sign-in"];

  it.each(phonebankPages)("serves %s from Phone Bank only", async (path) => {
    expect(await destinationFor(`${SUITE}${path}`)).toBe(`${PHONEBANK}${path}`);
    expect(await destinationFor(`${PHONEBANK}${path}`)).toBeNull();
  });

  it.each(suitePages)("serves %s from the suite only", async (path) => {
    expect(await destinationFor(`${PHONEBANK}${path}`)).toBe(`${SUITE}${path}`);
    expect(await destinationFor(`${SUITE}${path}`)).toBeNull();
  });

  it.each([SUITE, PHONEBANK, VERCEL])("takes old admin campaign links on %s straight to Phone Bank", async (origin) => {
    expect(await destinationFor(`${origin}/admin/campaigns/abc`)).toBe(`${PHONEBANK}/campaigns/abc`);
    expect(await destinationFor(`${origin}/admin?tab=create`)).toBe(`${PHONEBANK}/campaigns?tab=create`);
  });

  it.each([SUITE, PHONEBANK, VERCEL])("never redirects the API, health check or audio on %s", async (origin) => {
    for (const path of ["/api/twilio/browser?org=1", "/api/admin/campaigns/abc", "/health", "/audio/ringback.wav"]) {
      expect(await destinationFor(`${origin}${path}`)).toBeNull();
    }
  });

  it.each(["/", "/dialer", "/healthy", "/tutorial/2"])("sends %s on the Vercel address to the suite", async (path) => {
    expect(await destinationFor(`${VERCEL}${path}`)).toBe(`${SUITE}${path}`);
  });

  it("serves the home page on both addresses", async () => {
    expect(await destinationFor(`${SUITE}/`)).toBeNull();
    expect(await destinationFor(`${PHONEBANK}/`)).toBeNull();
  });

  it("uses temporary redirects, so the switch can be undone", () => {
    expect(buildRedirects().every((rule) => "permanent" in rule && rule.permanent === false)).toBe(true);
  });
});
