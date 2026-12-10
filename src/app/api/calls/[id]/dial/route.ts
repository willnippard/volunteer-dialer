import { requireVolunteer } from "@/phonebank/lib/guards";
import { startRecipientLeg } from "@/phonebank/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/phonebank/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";
import { voiceProviderForCampaign } from "@/phonebank/lib/calls/simulated";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { session, campaign } = await requireVolunteer();
    const { id } = await params;
    const call = await startRecipientLeg(
      { id, userId: session.id },
      new SupabaseCallRepository(),
      await voiceProviderForCampaign(campaign),
    );
    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
