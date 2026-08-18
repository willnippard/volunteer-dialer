import { getServerConfig } from "@/lib/config";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { hangupTwiml } from "@/lib/twilio/twiml";
import { parseAndValidateTwilioForm } from "@/lib/twilio/validate-webhook";

export async function POST(request: Request) {
  try {
    const config = getServerConfig();
    const form = await parseAndValidateTwilioForm(request, config.twilioAuthToken, config.appBaseUrl);
    const sessionId = new URL(request.url).searchParams.get("session") || "";
    const callSid = form.get("CallSid") || "";
    const now = new Date().toISOString();
    const admin = createAdminSupabaseClient();
    const { error } = await admin
      .from("call_audit")
      .update({ voicemail_state: "completed", voicemail_completed_at: now, updated_at: now })
      .eq("id", sessionId)
      .eq("recipient_call_sid", callSid)
      .eq("voicemail_state", "playing");
    if (error) throw error;
    return new Response(hangupTwiml(), {
      headers: { "Content-Type": "text/xml; charset=utf-8" },
    });
  } catch {
    return new Response(hangupTwiml(), {
      status: 403,
      headers: { "Content-Type": "text/xml; charset=utf-8" },
    });
  }
}
