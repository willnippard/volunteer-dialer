import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth/guards";
import { createCampaign } from "@/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";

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
