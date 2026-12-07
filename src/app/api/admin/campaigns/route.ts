import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth/guards";
import { createCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request) {
  try {
    const actor = await requireStaff();
    const body = (await request.json().catch(() => null)) as
      | { name?: unknown; volunteerPassword?: unknown }
      | null;
    const name = typeof body?.name === "string" ? body.name : "";
    const volunteerPassword = typeof body?.volunteerPassword === "string" ? body.volunteerPassword : "";

    const campaign = await createCampaign(
      { name, volunteerPassword },
      actor,
      new SupabaseCampaignRepository(),
    );
    return NextResponse.json({ campaign });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
