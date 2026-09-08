import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import type { CampaignFormConfig } from "@/lib/campaigns/form-config";
import {
  getManagedCampaign,
  renameCampaign,
  setCampaignCallScript,
  setCampaignFormConfig,
} from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as
      | { name?: unknown; callScript?: unknown; formConfig?: unknown }
      | null;
    const repository = new SupabaseCampaignRepository();

    if (typeof body?.name === "string") {
      await renameCampaign(id, body.name, actor, repository);
    }
    if (typeof body?.callScript === "string") {
      await setCampaignCallScript(id, body.callScript, actor, repository);
    }
    if (typeof body?.formConfig === "object" && body.formConfig !== null) {
      await setCampaignFormConfig(id, body.formConfig as CampaignFormConfig, actor, repository);
    }

    const campaign = await getManagedCampaign(id, actor, repository);
    return NextResponse.json({ campaign });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
