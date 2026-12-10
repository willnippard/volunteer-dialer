import { NextResponse } from "next/server";
import { AdminServiceError } from "@/lib/admin-errors";
import { requireStaff } from "@/lib/auth/guards";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";
import { isUuid } from "@/lib/uuid";
import { addToCampaignRoster } from "@/phonebank/lib/roster";
import { SupabaseVolunteerRepository } from "@/lib/volunteers/supabase-repository";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireStaff();
    const { id } = await params;
    if (!isUuid(id)) throw new AdminServiceError("NOT_FOUND", "That campaign could not be found.");
    const body = (await request.json().catch(() => null)) as { volunteerId?: unknown; name?: unknown } | null;
    if (body?.volunteerId !== undefined && !isUuid(body.volunteerId)) {
      throw new AdminServiceError("NOT_FOUND", "That volunteer could not be found.");
    }
    const volunteer = await addToCampaignRoster(
      id,
      {
        volunteerId: isUuid(body?.volunteerId) ? body.volunteerId : undefined,
        name: typeof body?.name === "string" ? body.name : undefined,
      },
      actor,
      { campaigns: new SupabaseCampaignRepository(), volunteers: new SupabaseVolunteerRepository() },
    );
    return NextResponse.json({ volunteer: { id: volunteer.id, displayName: volunteer.displayName } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
