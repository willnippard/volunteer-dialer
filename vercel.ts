import type { VercelConfig } from "@vercel/config/v1";

export const config: VercelConfig = {
  crons: [{ path: "/api/qomon/sync", schedule: "*/5 * * * *" }],
};
