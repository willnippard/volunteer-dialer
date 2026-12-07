import { createCampaignVoicemailSignedUrl } from "@/lib/campaigns/voicemail";
import { requireVolunteerIdentity } from "@/lib/auth/guards";
import { leaveVoicemailOwnedCall } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { callSettingsForSession, voiceProviderForCampaign } from "@/lib/calls/simulated";
import { webhookUrl } from "@/lib/twilio/client";
import { voicemailTwiml } from "@/lib/twilio/twiml";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { session } = await requireVolunteerIdentity();
    const { id } = await params;
    const settings = await callSettingsForSession(session);
    // A simulated call plays nothing, so it doesn't need a recording uploaded.
    const signedUrl = settings.simulateCalls
      ? "https://example.invalid/simulated-voicemail.mp3"
      : await createCampaignVoicemailSignedUrl(session.campaignId);
    if (!signedUrl) {
      throw new Error("Voicemail media is unavailable");
    }

    const completionUrl = webhookUrl("/api/twilio/voicemail-complete", session.orgId, { session: id });
    const call = await leaveVoicemailOwnedCall(
      { id, userId: session.id, twiml: voicemailTwiml(signedUrl, completionUrl) },
      new SupabaseCallRepository(),
      await voiceProviderForCampaign(settings),
    );

    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
