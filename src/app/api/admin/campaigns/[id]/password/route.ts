import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth/guards";
import { setCampaignPassword } from "@/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireStaff();
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as { newPassword?: unknown } | null;
    const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";

    await setCampaignPassword(id, newPassword, actor, new SupabaseCampaignRepository());
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
