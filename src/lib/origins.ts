function readOrigin(name: "SUITE_ORIGIN" | "PHONEBANK_ORIGIN"): string | null {
  const value = process.env[name]?.trim();
  if (!value) return null;
  const parsed = URL.canParse(value) ? new URL(value) : null;
  if (!parsed || !/^https?:$/.test(parsed.protocol) || parsed.href !== `${parsed.origin}/`) {
    throw new Error(`${name} must be an origin such as https://www.example.ca, with no path`);
  }
  return parsed.origin;
}

export function suiteUrl(path: string): string {
  return `${readOrigin("SUITE_ORIGIN") ?? ""}${path}`;
}

export function phonebankUrl(path: string): string {
  return `${readOrigin("PHONEBANK_ORIGIN") ?? ""}${path}`;
}

export function getCookieDomain(): string | undefined {
  return process.env.COOKIE_DOMAIN?.trim() || undefined;
}

export function getSuiteOrigins(): { suite: string; phonebank: string } | null {
  const suite = readOrigin("SUITE_ORIGIN");
  const phonebank = readOrigin("PHONEBANK_ORIGIN");
  if (!suite || !phonebank) return null;
  if (new URL(suite).hostname === new URL(phonebank).hostname) {
    throw new Error("SUITE_ORIGIN and PHONEBANK_ORIGIN must use different hostnames");
  }
  return { suite, phonebank };
}
