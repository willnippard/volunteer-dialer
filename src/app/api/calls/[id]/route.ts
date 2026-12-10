import { requireVolunteerIdentity } from "@/phonebank/lib/guards";
import { advanceSimulatedCall, callSettingsForSession } from "@/phonebank/lib/calls/simulated";
import { getOwnedCall } from "@/phonebank/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/phonebank/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { session } = await requireVolunteerIdentity();
    const { id } = await params;
    const repository = new SupabaseCallRepository();
    let call = await getOwnedCall(id, session.id, repository);
    // A simulated call has no Twilio webhook to say it was answered; the
    // dialer's poll is what moves it along.
    if (call.status === "ringing" && (await callSettingsForSession(session)).simulateCalls) {
      if (await advanceSimulatedCall(call, repository)) call = await getOwnedCall(id, session.id, repository);
    }
    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
