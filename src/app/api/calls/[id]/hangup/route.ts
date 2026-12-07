import { requireVolunteerIdentity } from "@/lib/auth/guards";
import { hangUpOwnedCall } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { callSettingsForSession, voiceProviderForCampaign } from "@/lib/calls/simulated";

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
