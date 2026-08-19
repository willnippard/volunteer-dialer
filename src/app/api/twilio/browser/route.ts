import { SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { getServerConfig } from "@/lib/config";
import { voiceIdentity } from "@/lib/twilio/token";
import { browserConferenceTwiml, hangupTwiml } from "@/lib/twilio/twiml";
import { parseAndValidateTwilioForm } from "@/lib/twilio/validate-webhook";

function xmlResponse(xml: string, status = 200) {
  return new Response(xml, { status, headers: { "Content-Type": "text/xml; charset=utf-8" } });
}

export async function POST(request: Request) {
  try {
    const config = getServerConfig();
    const form = await parseAndValidateTwilioForm(request, config.twilioAuthToken, config.appBaseUrl);
    const id = form.get("CallSessionId") || "";
    const from = form.get("From") || "";
    const callSid = form.get("CallSid") || "";
    const repository = new SupabaseCallRepository();
    const session = await repository.findById(id);

    if (!session || from !== `client:${voiceIdentity(session.userId)}` || !/^CA[0-9a-f]{32}$/i.test(callSid)) {
      return xmlResponse(hangupTwiml(), 403);
    }

    await repository.attachBrowserSid(session.id, callSid);
    if (session.status === "preparing") await repository.transition(session.id, "connecting");
    return xmlResponse(
      browserConferenceTwiml(session.conferenceName, `${config.appBaseUrl}/api/twilio/ringback`),
    );
  } catch {
    return xmlResponse(hangupTwiml(), 403);
  }
}
