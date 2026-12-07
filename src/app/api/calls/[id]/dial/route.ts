import { requireVolunteer } from "@/lib/auth/guards";
import { startRecipientLeg } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { voiceProviderForCampaign } from "@/lib/calls/simulated";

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
