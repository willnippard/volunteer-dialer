import { requireVolunteerIdentity } from "@/lib/auth/guards";
import { isCallActive } from "@/lib/calls/domain";
import { getOwnedCall } from "@/lib/calls/service";
import { SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { callSettingsForSession, voiceTokenForCampaign } from "@/lib/calls/simulated";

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
