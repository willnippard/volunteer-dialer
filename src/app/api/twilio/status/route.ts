import type { CallStatus } from "@/lib/calls/domain";
import { getServerConfig } from "@/lib/config";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { parseAndValidateTwilioForm } from "@/lib/twilio/validate-webhook";

const statusMap: Record<string, CallStatus | undefined> = {
  queued: "connecting",
  ringing: "ringing",
  "in-progress": "active",
  completed: "completed",
  busy: "busy",
  "no-answer": "no_answer",
  failed: "failed",
  canceled: "canceled",
};

export async function POST(request: Request) {
  try {
    const config = getServerConfig();
    const form = await parseAndValidateTwilioForm(request, config.twilioAuthToken, config.appBaseUrl);
    const callSid = form.get("CallSid") || "";
    const status = statusMap[form.get("CallStatus") || ""];
    if (!status || !/^CA[0-9a-f]{32}$/i.test(callSid)) return new Response(null, { status: 204 });

    const rawDuration = form.get("CallDuration");
    const duration = rawDuration && /^\d+$/.test(rawDuration) ? Number(rawDuration) : null;
    const failureCode = form.get("ErrorCode") || form.get("SipResponseCode");
    const admin = createAdminSupabaseClient();
    await admin.rpc("apply_call_status", {
      p_recipient_call_sid: callSid,
      p_status: status,
      p_connected_duration_seconds: duration,
      p_failure_code: failureCode,
    });
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 403 });
  }
}
