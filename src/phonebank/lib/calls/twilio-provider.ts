import { getTwilioCredentials } from "@/lib/organizations/credentials";
import { twilioClientFor, webhookUrl } from "@/lib/twilio/client";
import { recipientConferenceTwiml } from "@/lib/twilio/twiml";
import type { VoiceProvider } from "@/phonebank/lib/calls/service";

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
