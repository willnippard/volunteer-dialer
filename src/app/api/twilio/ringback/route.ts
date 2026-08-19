import { getServerConfig } from "@/lib/config";
import { hangupTwiml, ringbackTwiml } from "@/lib/twilio/twiml";
import { parseAndValidateTwilioForm } from "@/lib/twilio/validate-webhook";

function xmlResponse(xml: string, status = 200) {
  return new Response(xml, { status, headers: { "Content-Type": "text/xml; charset=utf-8" } });
}

export async function POST(request: Request) {
  try {
    const config = getServerConfig();
    await parseAndValidateTwilioForm(request, config.twilioAuthToken, config.appBaseUrl);
    return xmlResponse(ringbackTwiml(`${config.appBaseUrl}/audio/ringback.wav`));
  } catch {
    return xmlResponse(hangupTwiml(), 403);
  }
}
