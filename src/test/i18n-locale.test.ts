import { beforeEach, describe, expect, it, vi } from "vitest";

let store: Map<string, string>;

// getLocale/setLocale read and write the incoming request's cookie via
// Next's ambient cookies() (next/headers), which only works inside Next's
// own request handling -- not when calling these functions directly in a
// test. Stand in for it with a fake cookie jar the test controls directly
// (same pattern as src/test/admin-password.test.ts).
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (store.has(name) ? { value: store.get(name) } : undefined),
    set: (name: string, value: string) => {
      store.set(name, value);
    },
  }),
}));

const { getLocale } = await import("@/lib/i18n/locale");
const { getServerDictionary } = await import("@/lib/i18n/server-dictionary");
const { setLocale } = await import("@/lib/i18n/actions");
const { getDictionary } = await import("@/lib/i18n/dictionaries");

describe("getLocale", () => {
  beforeEach(() => {
    store = new Map();
  });

  it("defaults to English when no cookie is set", async () => {
    expect(await getLocale()).toBe("en");
  });

  it("returns the cookie's locale when it's valid", async () => {
    store.set("dialer_locale", "fr");
    expect(await getLocale()).toBe("fr");
  });

  it("falls back to English for an invalid cookie value", async () => {
    store.set("dialer_locale", "de");
    expect(await getLocale()).toBe("en");
  });
});

describe("getServerDictionary", () => {
  beforeEach(() => {
    store = new Map();
  });

  it("resolves using the current locale cookie", async () => {
    store.set("dialer_locale", "fr");
    expect(await getServerDictionary()).toBe(getDictionary("fr"));
  });

  it("defaults to the English dictionary with no cookie", async () => {
    expect(await getServerDictionary()).toBe(getDictionary("en"));
  });
});

describe("setLocale", () => {
  beforeEach(() => {
    store = new Map();
  });

  it("writes a valid locale to the cookie", async () => {
    await setLocale("fr");
    expect(store.get("dialer_locale")).toBe("fr");
  });

  it("ignores an invalid locale", async () => {
    // @ts-expect-error exercising the runtime guard against a bad value
    await setLocale("de");
    expect(store.has("dialer_locale")).toBe(false);
  });
});
