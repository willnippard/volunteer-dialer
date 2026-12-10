import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth/guards";
import { safeErrorResponse } from "@/app/api/http-error";
import { createOrganization } from "@/lib/organizations/service";
import { SupabaseOrganizationRepository } from "@/lib/organizations/supabase-repository";

export async function POST(request: Request) {
  try {
    const actor = await requireStaff({ superAdmin: true });
    const body = (await request.json().catch(() => null)) as { name?: unknown } | null;
    const organization = await createOrganization(
      { name: typeof body?.name === "string" ? body.name : "" },
      actor,
      new SupabaseOrganizationRepository(),
    );
    return NextResponse.json({ organization });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
