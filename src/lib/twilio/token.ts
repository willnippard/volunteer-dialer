import twilio from "twilio";
import { getTwilioCredentials } from "@/lib/organizations/credentials";

export function voiceIdentity(userId: string): string {
  return `user_${userId.replace(/-/g, "")}`;
}

// Minted with the organization's subaccount and TwiML App, so the browser leg
// is that organization's call from the start.
export async function createVoiceToken(userId: string, orgId: string): Promise<string> {
  const credentials = await getTwilioCredentials(orgId);
  const token = new twilio.jwt.AccessToken(
    credentials.accountSid,
    credentials.apiKeySid,
    credentials.apiKeySecret,
    { identity: voiceIdentity(userId), ttl: 3600 },
  );
  token.addGrant(
    new twilio.jwt.AccessToken.VoiceGrant({
      outgoingApplicationSid: credentials.twimlAppSid,
      incomingAllow: false,
    }),
  );
  return token.toJwt();
}
