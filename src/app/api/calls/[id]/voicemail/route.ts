import { requireVolunteerSession } from "@/lib/auth/session";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import { selectVoicemail } from "@/lib/campaigns/voicemail-rules";
import { createVoicemailSignedUrl } from "@/lib/campaigns/voicemail";
import { leaveVoicemailOwnedCall } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { getServerConfig } from "@/lib/config";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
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
    const completionUrl = `${config.appBaseUrl}/api/twilio/voicemail-complete?session=${encodeURIComponent(id)}`;

    const call = await leaveVoicemailOwnedCall(
      {
        id,
        userId: user.id,
        // Runs after the call is claimed and ownership-checked, so the
        // recording is chosen from the verified session's own contact.
        twiml: async (session) => {
          const contact = await new SupabaseContactRepository().getVoicemailMatchContext(
            session.contactId,
          );
          // The claim flow already guarantees this; the assertion is defence
          // in depth, matching the existing contact-privacy posture.
          if (!contact || contact.campaignId !== user.campaignId) {
            throw new Error("Voicemail media is unavailable");
          }

          const voicemails = await new SupabaseCampaignVoicemailRepository().listByCampaign(
            user.campaignId,
          );
          const selected = selectVoicemail(contact, voicemails);
          if (!selected) {
            throw new Error("Voicemail media is unavailable");
          }

          const signedUrl = await createVoicemailSignedUrl(selected.objectPath);
          if (!signedUrl) {
            throw new Error("Voicemail media is unavailable");
          }

          return voicemailTwiml(signedUrl, completionUrl);
        },
      },
      new SupabaseCallRepository(),
      createTwilioVoiceProvider(),
    );

    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
