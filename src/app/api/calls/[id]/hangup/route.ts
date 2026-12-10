import { requireVolunteerIdentity } from "@/phonebank/lib/guards";
import { hangUpOwnedCall } from "@/phonebank/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/phonebank/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";
import { callSettingsForSession, voiceProviderForCampaign } from "@/phonebank/lib/calls/simulated";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { session } = await requireVolunteerIdentity();
    const { id } = await params;
    const call = await hangUpOwnedCall(
      { id, userId: session.id },
      new SupabaseCallRepository(),
      await voiceProviderForCampaign(await callSettingsForSession(session)),
    );
    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
