import { getServerConfig } from "@/lib/config";
import { incomingTwiml } from "@/lib/twilio/twiml";
import { parseAndValidateTwilioForm } from "@/lib/twilio/validate-webhook";

export async function POST(request: Request) {
  try {
    const config = getServerConfig();
    await parseAndValidateTwilioForm(request, config.twilioAuthToken, config.appBaseUrl);
    return new Response(incomingTwiml(), {
      headers: { "Content-Type": "text/xml; charset=utf-8" },
    });
  } catch {
    return new Response(null, { status: 403 });
  }
}
