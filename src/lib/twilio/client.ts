import twilio from "twilio";
import { getServerConfig } from "@/lib/config";
import type { TwilioCredentials } from "@/lib/organizations/credentials";

export function twilioClientFor(credentials: TwilioCredentials) {
  return twilio(credentials.apiKeySid, credentials.apiKeySecret, {
    accountSid: credentials.accountSid,
  });
}

// Every URL handed to Twilio names the organization, so the webhook knows
// whose auth token signed it (see validate-webhook.ts).
export function webhookUrl(path: string, orgId: string, params: Record<string, string> = {}): string {
  const url = new URL(`${getServerConfig().appBaseUrl}${path}`);
  url.searchParams.set("org", orgId);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}
