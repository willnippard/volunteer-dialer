import type { VercelConfig } from "@vercel/config/v1";

export const config: VercelConfig = {
  // Daily, because the Hobby plan allows no more. Retries Qomon syncs that
  // failed in the request's after() block (each interaction/target is capped
  // at 5 attempts) and refreshes support levels. 10:00 UTC is early morning
  // across Canada, before most calling starts.
  crons: [{ path: "/api/qomon/sync", schedule: "0 10 * * *" }],
};
