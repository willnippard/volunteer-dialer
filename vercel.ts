import type { VercelConfig } from "@vercel/config/v1";

export const config: VercelConfig = {
  // Cron disabled for now — Qomon sync failures are identified and handled
  // independently from qomon_sync_log rather than auto-retried on a schedule.
  // Re-enable once ready: crons: [{ path: "/api/qomon/sync", schedule: "*/5 * * * *" }],
  crons: [],
};
