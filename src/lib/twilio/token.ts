import twilio from "twilio";
import { getServerConfig } from "@/lib/config";

export function voiceIdentity(userId: string): string {
  return `user_${userId.replace(/-/g, "")}`;
}

export function createVoiceToken(userId: string): string {
  const config = getServerConfig();
  const token = new twilio.jwt.AccessToken(
    config.twilioAccountSid,
    config.twilioApiKeySid,
    config.twilioApiKeySecret,
    { identity: voiceIdentity(userId), ttl: 3600 },
  );
  token.addGrant(
    new twilio.jwt.AccessToken.VoiceGrant({
      outgoingApplicationSid: config.twilioTwimlAppSid,
      incomingAllow: false,
    }),
  );
  return token.toJwt();
}
