import twilio from "twilio";
import { getServerConfig } from "@/lib/config";
import type { VoiceProvider } from "@/lib/calls/service";
import { recipientConferenceTwiml } from "@/lib/twilio/twiml";

export function createTwilioClient() {
  const config = getServerConfig();
  return twilio(config.twilioApiKeySid, config.twilioApiKeySecret, {
    accountSid: config.twilioAccountSid,
  });
}

export function createTwilioVoiceProvider(): VoiceProvider {
  const client = createTwilioClient();
  const config = getServerConfig();

  return {
    async createRecipientCall(input) {
      const call = await client.calls.create({
        to: input.destinationE164,
        from: config.twilioPhoneNumber,
        twiml: recipientConferenceTwiml(input.conferenceName),
        record: false,
        timeLimit: 7200,
        statusCallback: `${config.appBaseUrl}/api/twilio/status?session=${encodeURIComponent(input.sessionId)}`,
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
