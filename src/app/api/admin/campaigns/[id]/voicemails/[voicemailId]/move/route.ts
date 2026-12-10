import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth/guards";
import { getCampaignForSettings } from "@/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";
import { SupabaseCampaignVoicemailRepository } from "@/phonebank/lib/campaigns/voicemail-repository";
import { safeErrorResponse } from "@/app/api/http-error";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; voicemailId: string }> },
) {
  try {
    const actor = await requireStaff();
    const { id, voicemailId } = await params;
    await getCampaignForSettings(id, actor, new SupabaseCampaignRepository());

    const repository = new SupabaseCampaignVoicemailRepository();
    const existing = await repository.findById(voicemailId);
    // getCampaignForSettings only authorises the campaign in the URL.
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
