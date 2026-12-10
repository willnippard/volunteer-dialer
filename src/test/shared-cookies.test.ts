import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const jar = new Map<string, string>();
const set = vi.fn();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set,
  }),
}));

const { POST: signOut } = await import("@/app/api/auth/sign-out/route");
const { createSessionToken, getSession, sessionCookieName, sessionCookieOptions } = await import("@/lib/auth/session");
const { setLocale } = await import("@/lib/i18n/actions");
const { getLocale } = await import("@/lib/i18n/locale");

const signOutCookie = async () =>
  (await signOut(new Request("https://phonebank.example.ca/api/auth/sign-out", { method: "POST" }))).headers.get(
    "set-cookie",
  );

describe("cookies", () => {
  beforeEach(() => {
    jar.clear();
    set.mockClear();
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
  });
  afterEach(() => vi.unstubAllEnvs());

  describe("without a shared domain", () => {
    beforeEach(() => vi.stubEnv("COOKIE_DOMAIN", ""));

    it("keeps the original names and stays on one host", async () => {
      expect(sessionCookieName()).toBe("dialer_session");
      expect(sessionCookieOptions(60).domain).toBeUndefined();
      const cookie = await signOutCookie();
      expect(cookie).toMatch(/^dialer_session=;.*Max-Age=0/);
      expect(cookie).not.toMatch(/Domain/i);
      await setLocale("fr");
      expect(set).toHaveBeenCalledWith("dialer_locale", "fr", expect.objectContaining({ domain: undefined }));
    });
  });

  describe("with a shared domain", () => {
    beforeEach(() => vi.stubEnv("COOKIE_DOMAIN", "example.ca"));

    it("signs out of every address", async () => {
      const cookie = await signOutCookie();
      expect(cookie).toMatch(/^suite_session=;/);
      expect(cookie).toMatch(/Max-Age=0/);
      expect(cookie).toMatch(/Domain=example\.ca/);
    });

    it("reads the shared session and ignores the old one", async () => {
      const { token } = createSessionToken({ role: "event", orgId: "org-1", name: "Samm" });
      jar.set("dialer_session", token);
      expect(await getSession()).toBeNull();
      jar.set("suite_session", token);
      expect(await getSession()).toMatchObject({ name: "Samm" });
    });

    it("shares the language, starting from the old choice", async () => {
      jar.set("dialer_locale", "fr");
      expect(await getLocale()).toBe("fr");
      jar.set("suite_locale", "en");
      expect(await getLocale()).toBe("en");
      await setLocale("fr");
      expect(set).toHaveBeenCalledWith("suite_locale", "fr", expect.objectContaining({ domain: "example.ca" }));
    });
  });
});
