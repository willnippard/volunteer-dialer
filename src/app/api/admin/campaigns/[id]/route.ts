import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import {
  getManagedCampaign,
  renameCampaign,
  setCampaignCallScript,
  setCampaignPrioritizeDonors,
  setCampaignDeprioritizeMembers,
  setCampaignCallbacksEnabled,
} from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as { name?: unknown; callScript?: unknown; prioritizeDonors?: unknown; deprioritizeMembers?: unknown; callbacksEnabled?: unknown } | null;
    const repository = new SupabaseCampaignRepository();

    if (typeof body?.name === "string") {
      await renameCampaign(id, body.name, actor, repository);
    }
    if (typeof body?.callScript === "string") {
      await setCampaignCallScript(id, body.callScript, actor, repository);
    }
    if (typeof body?.prioritizeDonors === "boolean") {
      await setCampaignPrioritizeDonors(id, body.prioritizeDonors, actor, repository);
    }
    if (typeof body?.deprioritizeMembers === "boolean") {
      await setCampaignDeprioritizeMembers(id, body.deprioritizeMembers, actor, repository);
    }
    if (typeof body?.callbacksEnabled === "boolean") {
      await setCampaignCallbacksEnabled(id, body.callbacksEnabled, actor, repository);
    }

    const campaign = await getManagedCampaign(id, actor, repository);
    return NextResponse.json({ campaign });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
