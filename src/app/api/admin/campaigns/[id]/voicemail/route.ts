import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { getManagedCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { uploadCampaignVoicemail } from "@/lib/campaigns/voicemail";
import { safeErrorResponse } from "@/lib/http-error";

// request.formData() can hand back a File built against a different global
// registry than this module's `File` (e.g. under the Vitest+jsdom test
// environment, Node's native fetch/undici parser constructs its File from
// node:buffer while `File` here resolves to jsdom's class), so a plain
// `instanceof File` check is unreliable across that boundary. Duck-type
// instead, then rehydrate into this realm's File before handing it off.
function isFileLike(value: unknown): value is Blob & { name: string; type: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { arrayBuffer?: unknown }).arrayBuffer === "function" &&
    typeof (value as { name?: unknown }).name === "string" &&
    typeof (value as { size?: unknown }).size === "number"
  );
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id } = await params;
    // Confirms the actor can manage this campaign before touching storage.
    await getManagedCampaign(id, actor, new SupabaseCampaignRepository());

    const formData = await request.formData();
    const uploaded = formData.get("file");
    if (!isFileLike(uploaded)) {
      return NextResponse.json({ error: "Choose an MP3 file to upload." }, { status: 400 });
    }

    const file = new File([await uploaded.arrayBuffer()], uploaded.name, { type: uploaded.type });
    await uploadCampaignVoicemail(id, file);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
