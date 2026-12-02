import type { VercelConfig } from "@vercel/config/v1";

export const config: VercelConfig = {
  schedules: {
    // Retries Qomon syncs that failed in the request's after() block (each
    // interaction/target is capped at 5 attempts, so 5 days) and refreshes
    // support levels. Daily is enough; 05:00 Toronto is before calling starts.
    // Run it on demand from the project's Schedules page or with
    // `vercel schedules invoke qomon-sync`.
    "qomon-sync": {
      schedule: "0 5 * * *",
      timezone: "America/Toronto",
      path: "/api/qomon/sync",
    },
  },
};
