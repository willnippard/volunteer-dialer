import { requireVolunteerSession } from "@/lib/auth/session";
import { createCallSession } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { getServerConfig } from "@/lib/config";
import { safeErrorResponse } from "@/lib/http-error";
import { createVoiceToken } from "@/lib/twilio/token";

export async function POST(request: Request) {
  try {
    const user = await requireVolunteerSession();
    const body = (await request.json().catch(() => null)) as
      | { contactId?: unknown; idempotencyKey?: unknown }
      | null;
    const contactId = typeof body?.contactId === "string" ? body.contactId : "";
    const idempotencyKey = typeof body?.idempotencyKey === "string" ? body.idempotencyKey : "";
    const { maxConcurrentCalls } = getServerConfig();
    const repository = new SupabaseCallRepository();
    const session = await createCallSession(
      { contactId, idempotencyKey, user, globalCallLimit: maxConcurrentCalls },
      repository,
    );

    return Response.json(
      { call: publicCall(session), token: createVoiceToken(user.id) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
