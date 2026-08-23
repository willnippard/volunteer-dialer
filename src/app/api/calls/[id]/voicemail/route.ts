import { createCampaignVoicemailSignedUrl } from "@/lib/campaigns/voicemail";
import { requireVolunteerSession } from "@/lib/auth/session";
import { leaveVoicemailOwnedCall } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { getServerConfig } from "@/lib/config";
import { safeErrorResponse } from "@/lib/http-error";
import { createTwilioVoiceProvider } from "@/lib/twilio/client";
import { voicemailTwiml } from "@/lib/twilio/twiml";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireVolunteerSession();
    const { id } = await params;
    const config = getServerConfig();
    const signedUrl = await createCampaignVoicemailSignedUrl(user.campaignId);
    if (!signedUrl) {
      throw new Error("Voicemail media is unavailable");
    }

    const completionUrl = `${config.appBaseUrl}/api/twilio/voicemail-complete?session=${encodeURIComponent(id)}`;
    const call = await leaveVoicemailOwnedCall(
      { id, userId: user.id, twiml: voicemailTwiml(signedUrl, completionUrl) },
      new SupabaseCallRepository(),
      createTwilioVoiceProvider(),
    );

    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
