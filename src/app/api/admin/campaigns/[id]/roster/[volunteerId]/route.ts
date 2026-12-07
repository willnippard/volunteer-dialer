import { NextResponse } from "next/server";
import { AdminServiceError } from "@/lib/admin-errors";
import { requireStaff } from "@/lib/auth/guards";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { isUuid } from "@/lib/uuid";
import { removeFromCampaignRoster } from "@/lib/volunteers/admin";
import { SupabaseVolunteerRepository } from "@/lib/volunteers/supabase-repository";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; volunteerId: string }> },
) {
  try {
    const actor = await requireStaff();
    const { id, volunteerId } = await params;
    if (!isUuid(id) || !isUuid(volunteerId)) {
      throw new AdminServiceError("NOT_FOUND", "That roster entry could not be found.");
    }
    await removeFromCampaignRoster(id, volunteerId, actor, {
      campaigns: new SupabaseCampaignRepository(),
      volunteers: new SupabaseVolunteerRepository(),
    });
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
