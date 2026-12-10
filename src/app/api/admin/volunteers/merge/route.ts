import { NextResponse } from "next/server";
import { AdminServiceError } from "@/lib/admin-errors";
import { requireStaff } from "@/lib/auth/guards";
import { safeErrorResponse } from "@/app/api/http-error";
import { isUuid } from "@/lib/uuid";
import { mergeVolunteers } from "@/lib/volunteers/admin";
import { SupabaseVolunteerRepository } from "@/lib/volunteers/supabase-repository";

export async function POST(request: Request) {
  try {
    const actor = await requireStaff();
    const body = (await request.json().catch(() => null)) as { sourceId?: unknown; targetId?: unknown } | null;
    if (!isUuid(body?.sourceId) || !isUuid(body?.targetId)) {
      throw new AdminServiceError("INVALID", "Pick the volunteer to merge and the one to keep.");
    }
    await mergeVolunteers(
      { sourceId: body.sourceId, targetId: body.targetId },
      actor,
      new SupabaseVolunteerRepository(),
    );
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
