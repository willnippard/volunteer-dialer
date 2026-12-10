import { afterEach, describe, expect, it, vi } from "vitest";
import { getSuiteOrigins, phonebankUrl, suiteUrl } from "@/lib/origins";

describe("origins", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("leaves paths alone when no origins are set", () => {
    vi.stubEnv("SUITE_ORIGIN", "");
    vi.stubEnv("PHONEBANK_ORIGIN", "");
    expect(suiteUrl("/admin")).toBe("/admin");
    expect(phonebankUrl("/campaigns")).toBe("/campaigns");
    expect(getSuiteOrigins()).toBeNull();
  });

  it("sends each path to its own origin", () => {
    vi.stubEnv("SUITE_ORIGIN", "https://www.example.ca/");
    vi.stubEnv("PHONEBANK_ORIGIN", " https://phonebank.example.ca ");
    expect(suiteUrl("/admin")).toBe("https://www.example.ca/admin");
    expect(phonebankUrl("/")).toBe("https://phonebank.example.ca/");
  });

  it.each(["www.example.ca", "ftp://example.ca", "https://example.ca/app", "https://example.ca?x=1"])(
    "rejects %s",
    (value) => {
      vi.stubEnv("SUITE_ORIGIN", value);
      expect(() => suiteUrl("/admin")).toThrow("SUITE_ORIGIN must be an origin");
    },
  );

  it("rejects one hostname for both, which would redirect forever", () => {
    vi.stubEnv("SUITE_ORIGIN", "http://localhost:3000");
    vi.stubEnv("PHONEBANK_ORIGIN", "http://localhost:3001");
    expect(() => getSuiteOrigins()).toThrow("different hostnames");
  });
});
