import { requireVolunteerIdentity } from "@/phonebank/lib/guards";
import { isCallActive } from "@/phonebank/lib/calls/domain";
import { getOwnedCall } from "@/phonebank/lib/calls/service";
import { SupabaseCallRepository } from "@/phonebank/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";
import { callSettingsForSession, voiceTokenForCampaign } from "@/phonebank/lib/calls/simulated";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { session } = await requireVolunteerIdentity();
    const { id } = await params;
    const call = await getOwnedCall(id, session.id, new SupabaseCallRepository());
    if (!isCallActive(call.status)) {
      return Response.json({ error: "This call has already ended." }, { status: 409 });
    }
    return Response.json(
      { token: await voiceTokenForCampaign(session.id, await callSettingsForSession(session)) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
