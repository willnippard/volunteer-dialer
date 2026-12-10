import type { NextConfig } from "next";
import { buildRedirects } from "./src/lib/redirects";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async redirects() {
    return buildRedirects();
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "Permissions-Policy",
            value: "microphone=(self), speaker-selection=(self)",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
