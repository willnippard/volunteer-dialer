import { requireApprovedUser } from "@/lib/auth/approved-user";
import { leaveVoicemailOwnedCall } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { getServerConfig } from "@/lib/config";
import { safeErrorResponse } from "@/lib/http-error";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import { createTwilioVoiceProvider } from "@/lib/twilio/client";
import { voicemailTwiml } from "@/lib/twilio/twiml";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireApprovedUser();
    const { id } = await params;
    const config = getServerConfig();
    const admin = createAdminSupabaseClient();
    const { data, error } = await admin.storage
      .from(config.voicemailBucket)
      .createSignedUrl(config.voicemailObject, 600);

    if (error || !data?.signedUrl) {
      throw new Error("Voicemail media is unavailable");
    }

    const completionUrl = `${config.appBaseUrl}/api/twilio/voicemail-complete?session=${encodeURIComponent(id)}`;
    const call = await leaveVoicemailOwnedCall(
      { id, userId: user.id, twiml: voicemailTwiml(data.signedUrl, completionUrl) },
      new SupabaseCallRepository(),
      createTwilioVoiceProvider(),
    );

    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
