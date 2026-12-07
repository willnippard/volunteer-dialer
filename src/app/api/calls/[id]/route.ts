import { requireVolunteerIdentity } from "@/lib/auth/guards";
import { advanceSimulatedCall, callSettingsForSession } from "@/lib/calls/simulated";
import { getOwnedCall } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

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
