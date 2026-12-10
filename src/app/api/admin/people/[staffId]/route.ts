import { NextResponse } from "next/server";
import { AdminServiceError } from "@/lib/admin-errors";
import { requireStaff } from "@/lib/auth/guards";
import { safeErrorResponse } from "@/app/api/http-error";
import type { PermissionSet } from "@/lib/organizations/domain";
import { removeMember, updateMember } from "@/lib/organizations/people";
import { SupabasePeopleRepository } from "@/lib/organizations/supabase-people-repository";
import { isUuid } from "@/lib/uuid";

async function staffIdFrom(params: Promise<{ staffId: string }>): Promise<string> {
  const { staffId } = await params;
  if (!isUuid(staffId)) throw new AdminServiceError("NOT_FOUND", "That person isn't in this organization.");
  return staffId;
}

export async function PATCH(request: Request, { params }: { params: Promise<{ staffId: string }> }) {
  try {
    const actor = await requireStaff();
    const staffId = await staffIdFrom(params);
    const body = (await request.json().catch(() => null)) as { role?: unknown; permissions?: unknown } | null;
    await updateMember(
      staffId,
      {
        role: body?.role,
        permissions:
          body?.permissions && typeof body.permissions === "object"
            ? (body.permissions as Partial<PermissionSet>)
            : undefined,
      },
      actor,
      new SupabasePeopleRepository(),
    );
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}

export async function DELETE(_request: Request, { params }: { params: Promise<{ staffId: string }> }) {
  try {
    const actor = await requireStaff();
    await removeMember(await staffIdFrom(params), actor, new SupabasePeopleRepository());
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
