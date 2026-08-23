import { requireVolunteerSession } from "@/lib/auth/session";
import { startRecipientLeg } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { createTwilioVoiceProvider } from "@/lib/twilio/client";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireVolunteerSession();
    const { id } = await params;
    const call = await startRecipientLeg(
      { id, userId: user.id },
      new SupabaseCallRepository(),
      createTwilioVoiceProvider(),
    );
    return Response.json({ call: publicCall(call) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
