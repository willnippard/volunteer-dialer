import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth/guards";
import {
  getManagedCampaign,
  renameCampaign,
  setCampaignCallScript,
  setCampaignPrioritizeDonors,
  setCampaignDeprioritizeMembers,
  setCampaignCallbacksEnabled,
  setCampaignActive,
  setCampaignRequireRoster,
} from "@/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireStaff();
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as {
      name?: unknown;
      callScript?: unknown;
      prioritizeDonors?: unknown;
      deprioritizeMembers?: unknown;
      callbacksEnabled?: unknown;
      isActive?: unknown;
      requireRoster?: unknown;
    } | null;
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
    if (typeof body?.isActive === "boolean") {
      await setCampaignActive(id, body.isActive, actor, repository);
    }
    if (typeof body?.requireRoster === "boolean") {
      await setCampaignRequireRoster(id, body.requireRoster, actor, repository);
    }

    const campaign = await getManagedCampaign(id, actor, repository);
    return NextResponse.json({ campaign });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
