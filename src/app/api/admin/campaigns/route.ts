import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { createCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const body = (await request.json().catch(() => null)) as
      | { name?: unknown; volunteerPassword?: unknown; ownerAdminIds?: unknown }
      | null;
    const name = typeof body?.name === "string" ? body.name : "";
    const volunteerPassword = typeof body?.volunteerPassword === "string" ? body.volunteerPassword : "";
    const ownerAdminIds = Array.isArray(body?.ownerAdminIds)
      ? body.ownerAdminIds.filter((id): id is string => typeof id === "string")
      : [];

    const campaign = await createCampaign(
      { name, volunteerPassword, ownerAdminIds },
      actor,
      new SupabaseCampaignRepository(),
    );
    return NextResponse.json({ campaign });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
