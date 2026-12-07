import twilio from "twilio";
import { requireSession } from "@/lib/auth/session";
import { getTwilioCredentials } from "@/lib/organizations/credentials";
import { twilioClientFor } from "@/lib/twilio/client";

function errorDetails(error: unknown) {
  const value = error && typeof error === "object" ? (error as Record<string, unknown>) : {};
  return {
    code: typeof value.code === "number" || typeof value.code === "string" ? value.code : null,
    status: typeof value.status === "number" ? value.status : null,
    message: error instanceof Error ? error.message : "Unknown Twilio error",
  };
}

// Checks the signed-in user's organization's Twilio setup: that both its auth
// token and its API key can read its TwiML App.
export async function GET() {
  try {
    const session = await requireSession();
    const credentials = await getTwilioCredentials(session.orgId);
    const checkApplication = async (client: ReturnType<typeof twilioClientFor>) => {
      try {
        const application = await client.applications(credentials.twimlAppSid).fetch();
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

    const authTokenClient = twilio(credentials.accountSid, credentials.authToken);
    const [authTokenCheck, apiKeyCheck] = await Promise.all([
      checkApplication(authTokenClient),
      checkApplication(twilioClientFor(credentials)),
    ]);

    return Response.json({
      ok: authTokenCheck.ok && apiKeyCheck.ok,
      accountSid: credentials.accountSid,
      apiKeySid: credentials.apiKeySid,
      authTokenCheck,
      apiKeyCheck,
    });
  } catch (error) {
    return Response.json({ ok: false, error: errorDetails(error) }, { status: 502 });
  }
}
