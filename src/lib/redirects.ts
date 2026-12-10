import type { NextConfig } from "next";
import { getSuiteOrigins, phonebankUrl } from "./origins";

type Redirect = Awaited<ReturnType<NonNullable<NextConfig["redirects"]>>>[number];

const VERCEL_HOST = "volunteer-dialer.vercel.app";
const PHONEBANK_PATHS = ["/dialer", "/welcome", "/tutorial/:path*", "/test-setup", "/campaigns/:path*"];
const SUITE_PATHS = ["/admin/:path*", "/platform/:path*", "/sign-in"];

function fromHost(hostname: string, source: string, destination: string): Redirect {
  return {
    source,
    has: [{ type: "host", value: hostname.replaceAll(".", "\\.") }],
    destination,
    permanent: false,
  };
}

export function buildRedirects(): Redirect[] {
  const movedPages: Redirect[] = [
    { source: "/admin/campaigns/:id", destination: phonebankUrl("/campaigns/:id"), permanent: false },
    {
      source: "/admin",
      has: [{ type: "query", key: "tab", value: "(?:campaigns|create)" }],
      destination: phonebankUrl("/campaigns"),
      permanent: false,
    },
  ];

  const origins = getSuiteOrigins();
  if (!origins) return movedPages;

  const { suite, phonebank } = origins;
  return [
    ...movedPages,
    ...PHONEBANK_PATHS.map((path) => fromHost(new URL(suite).hostname, path, `${phonebank}${path}`)),
    ...SUITE_PATHS.map((path) => fromHost(new URL(phonebank).hostname, path, `${suite}${path}`)),
    fromHost(VERCEL_HOST, "/", `${suite}/`),
    fromHost(VERCEL_HOST, "/:path((?!api/|audio/|health$).+)", `${suite}/:path`),
  ];
}
