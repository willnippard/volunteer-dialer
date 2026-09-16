import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { getManagedCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; voicemailId: string }> },
) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id, voicemailId } = await params;
    await getManagedCampaign(id, actor, new SupabaseCampaignRepository());

    const body = (await request.json().catch(() => ({}))) as { direction?: string };
    if (body.direction !== "up" && body.direction !== "down") {
      return NextResponse.json({ error: "Choose a direction." }, { status: 400 });
    }

    await new SupabaseCampaignVoicemailRepository().move(voicemailId, body.direction);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
