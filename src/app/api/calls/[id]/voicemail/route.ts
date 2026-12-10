import { requireVolunteerIdentity } from "@/phonebank/lib/guards";
import type { CallSession } from "@/phonebank/lib/calls/domain";
import { leaveVoicemailOwnedCall } from "@/phonebank/lib/calls/service";
import { callSettingsForSession, voiceProviderForCampaign } from "@/phonebank/lib/calls/simulated";
import { publicCall, SupabaseCallRepository } from "@/phonebank/lib/calls/supabase-repository";
import { createVoicemailSignedUrl } from "@/phonebank/lib/campaigns/voicemail";
import { SupabaseCampaignVoicemailRepository } from "@/phonebank/lib/campaigns/voicemail-repository";
import { selectVoicemail } from "@/phonebank/lib/campaigns/voicemail-rules";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";
import { webhookUrl } from "@/lib/twilio/client";
import { voicemailTwiml } from "@/lib/twilio/twiml";

/** A signed link to the recording this call's contact should hear, if there is one. */
async function recordingUrl(call: CallSession, campaignId: string): Promise<string | null> {
  const contact = await new SupabaseContactRepository().getVoicemailMatchContext(call.contactId);
  // The claim flow already guarantees this; checked again because it decides
  // which campaign's recording plays.
  if (!contact || contact.campaignId !== campaignId) return null;

  const voicemails = await new SupabaseCampaignVoicemailRepository().listByCampaign(campaignId);
  const selected = selectVoicemail(contact, voicemails);
  return selected ? createVoicemailSignedUrl(selected.objectPath) : null;
}

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { session } = await requireVolunteerIdentity();
    const { id } = await params;
    const settings = await callSettingsForSession(session);
    const completionUrl = webhookUrl("/api/twilio/voicemail-complete", session.orgId, { session: id });

    const call = await leaveVoicemailOwnedCall(
      {
        id,
        userId: session.id,
        // Runs after the call is claimed and ownership-checked, so the
        // recording is chosen from the verified call's own contact.
        twiml: async (claimed) => {
          // A simulated call plays nothing, so it doesn't need a recording uploaded.
          const url = settings.simulateCalls
            ? "https://example.invalid/simulated-voicemail.mp3"
            : await recordingUrl(claimed, session.campaignId);
          if (!url) throw new Error("Voicemail media is unavailable");
          return voicemailTwiml(url, completionUrl);
        },
      },
      new SupabaseCallRepository(),
      await voiceProviderForCampaign(settings),
    );

    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
