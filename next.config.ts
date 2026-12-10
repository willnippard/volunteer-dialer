import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  async redirects() {
    return [
      { source: "/admin/campaigns/:id", destination: "/campaigns/:id", permanent: false },
      {
        source: "/admin",
        has: [{ type: "query", key: "tab", value: "(?:campaigns|create)" }],
        destination: "/campaigns",
        permanent: false,
      },
    ];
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
