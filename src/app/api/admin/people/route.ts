import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth/guards";
import { safeErrorResponse } from "@/app/api/http-error";
import type { PermissionSet } from "@/lib/organizations/domain";
import { addExistingStaff, addNewStaff } from "@/lib/organizations/people";
import { SupabasePeopleRepository } from "@/lib/organizations/supabase-people-repository";

// Adds someone to the organization the org admin is working in: a new staff
// account with a temporary password, or someone who already signs in
// (in another organization, say) by their name.
export async function POST(request: Request) {
  try {
    const actor = await requireStaff();
    const body = (await request.json().catch(() => null)) as
      | { existing?: unknown; name?: unknown; temporaryPassword?: unknown; role?: unknown; permissions?: unknown }
      | null;
    const name = typeof body?.name === "string" ? body.name : "";
    const permissions =
      body?.permissions && typeof body.permissions === "object"
        ? (body.permissions as Partial<PermissionSet>)
        : undefined;
    const repository = new SupabasePeopleRepository();

    if (body?.existing === true) {
      await addExistingStaff({ name, role: body.role, permissions }, actor, repository);
    } else {
      await addNewStaff(
        {
          name,
          temporaryPassword: typeof body?.temporaryPassword === "string" ? body.temporaryPassword : "",
          role: body?.role,
          permissions,
        },
        actor,
        repository,
      );
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
