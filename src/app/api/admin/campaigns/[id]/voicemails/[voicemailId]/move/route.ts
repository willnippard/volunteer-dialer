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

    const repository = new SupabaseCampaignVoicemailRepository();
    const existing = await repository.findById(voicemailId);
    // getManagedCampaign only authorises the campaign in the URL.
    // move_campaign_voicemail derives its campaign from the row and never
    // compares it against a caller-supplied campaign, so without this check
    // any campaign owner could reorder another campaign's recordings.
    if (!existing || existing.campaignId !== id) {
      return NextResponse.json({ error: "That recording could not be found." }, { status: 404 });
    }

    const body = (await request.json().catch(() => ({}))) as { direction?: string };
    if (body.direction !== "up" && body.direction !== "down") {
      return NextResponse.json({ error: "Choose a direction." }, { status: 400 });
    }

    await repository.move(voicemailId, body.direction);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
