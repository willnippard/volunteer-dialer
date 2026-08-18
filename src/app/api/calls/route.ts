import { requireApprovedUser } from "@/lib/auth/approved-user";
import { createCallSession } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { createVoiceToken } from "@/lib/twilio/token";

export async function POST(request: Request) {
  try {
    const user = await requireApprovedUser();
    const body = (await request.json().catch(() => null)) as
      | { destination?: unknown; idempotencyKey?: unknown }
      | null;
    const destination = typeof body?.destination === "string" ? body.destination : "";
    const idempotencyKey = typeof body?.idempotencyKey === "string" ? body.idempotencyKey : "";
    const repository = new SupabaseCallRepository();
    const session = await createCallSession({ destination, idempotencyKey, user }, repository);

    return Response.json(
      { call: publicCall(session), token: createVoiceToken(user.id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
