import { requireSession } from "@/lib/auth/session";
import { getServerConfig } from "@/lib/config";
import { createTwilioClient } from "@/lib/twilio/client";
import twilio from "twilio";

function errorDetails(error: unknown) {
  const value = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  return {
    code: typeof value.code === "number" || typeof value.code === "string" ? value.code : null,
    status: typeof value.status === "number" ? value.status : null,
    message: error instanceof Error ? error.message : "Unknown Twilio error",
  };
}

export async function GET() {
  try {
    await requireSession();
    const config = getServerConfig();
    const checkApplication = async (client: ReturnType<typeof createTwilioClient>) => {
      try {
        const application = await client.applications(config.twilioTwimlAppSid).fetch();
        return {
          ok: true as const,
          accountSid: application.accountSid,
          sid: application.sid,
          friendlyName: application.friendlyName,
          voiceUrl: application.voiceUrl,
          voiceMethod: application.voiceMethod,
        };
      } catch (error) {
        return { ok: false as const, error: errorDetails(error) };
      }
    };

    const authTokenClient = twilio(config.twilioAccountSid, config.twilioAuthToken);
    const [authTokenCheck, apiKeyCheck] = await Promise.all([
      checkApplication(authTokenClient),
      checkApplication(createTwilioClient()),
    ]);

    return Response.json({
      ok: authTokenCheck.ok && apiKeyCheck.ok,
      accountSid: config.twilioAccountSid,
      apiKeySid: config.twilioApiKeySid,
      authTokenCheck,
      apiKeyCheck,
    });
  } catch (error) {
    return Response.json({ ok: false, error: errorDetails(error) }, { status: 502 });
  }
}
