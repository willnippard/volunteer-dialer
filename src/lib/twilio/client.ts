import twilio from "twilio";
import type { VoiceProvider } from "@/lib/calls/service";
import { getServerConfig } from "@/lib/config";
import { getTwilioCredentials, type TwilioCredentials } from "@/lib/organizations/credentials";
import { recipientConferenceTwiml } from "@/lib/twilio/twiml";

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

// Calls go out through the organization's own subaccount and number, so their
// cost lands on that subaccount in Twilio's usage reports.
export async function createTwilioVoiceProvider(orgId: string): Promise<VoiceProvider> {
  const credentials = await getTwilioCredentials(orgId);
  const client = twilioClientFor(credentials);

  return {
    async createRecipientCall(input) {
      const call = await client.calls.create({
        to: input.destinationE164,
        from: credentials.phoneNumber,
        twiml: recipientConferenceTwiml(input.conferenceName),
        record: false,
        timeLimit: 7200,
        statusCallback: webhookUrl("/api/twilio/status", orgId, { session: input.sessionId }),
        statusCallbackMethod: "POST",
        statusCallbackEvent: ["initiated", "ringing", "answered", "completed"],
      });
      return { sid: call.sid };
    },
    async endCall(sid) {
      await client.calls(sid).update({ status: "completed" });
    },
    async redirectCall(sid, callTwiml) {
      await client.calls(sid).update({ twiml: callTwiml });
    },
  };
}
