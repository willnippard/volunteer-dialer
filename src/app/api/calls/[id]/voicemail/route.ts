import { createCampaignVoicemailSignedUrl } from "@/lib/campaigns/voicemail";
import { requireVolunteerIdentity } from "@/lib/auth/guards";
import { leaveVoicemailOwnedCall } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { createTwilioVoiceProvider, webhookUrl } from "@/lib/twilio/client";
import { voicemailTwiml } from "@/lib/twilio/twiml";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { session } = await requireVolunteerIdentity();
    const { id } = await params;
    const signedUrl = await createCampaignVoicemailSignedUrl(session.campaignId);
    if (!signedUrl) {
      throw new Error("Voicemail media is unavailable");
    }

    const completionUrl = webhookUrl("/api/twilio/voicemail-complete", session.orgId, { session: id });
    const call = await leaveVoicemailOwnedCall(
      { id, userId: session.id, twiml: voicemailTwiml(signedUrl, completionUrl) },
      new SupabaseCallRepository(),
      await createTwilioVoiceProvider(session.orgId),
    );

    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
