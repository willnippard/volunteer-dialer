import { requireVolunteer, volunteerRef } from "@/lib/auth/guards";
import { createCallSession } from "@/lib/calls/service";
import { publicCall, SupabaseCallRepository } from "@/lib/calls/supabase-repository";
import { getServerConfig } from "@/lib/config";
import { safeErrorResponse } from "@/lib/http-error";
import { voiceTokenForCampaign } from "@/lib/calls/simulated";

export async function POST(request: Request) {
  try {
    const context = await requireVolunteer();
    const body = (await request.json().catch(() => null)) as
      | { contactId?: unknown; idempotencyKey?: unknown }
      | null;
    const contactId = typeof body?.contactId === "string" ? body.contactId : "";
    const idempotencyKey = typeof body?.idempotencyKey === "string" ? body.idempotencyKey : "";
    const { maxConcurrentCalls } = getServerConfig();
    const repository = new SupabaseCallRepository();
    const call = await createCallSession(
      {
        contactId,
        idempotencyKey,
        sessionId: context.session.id,
        volunteer: volunteerRef(context),
        globalCallLimit: maxConcurrentCalls,
      },
      repository,
    );

    return Response.json(
      { call: publicCall(call), token: await voiceTokenForCampaign(context.session.id, context.campaign) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
