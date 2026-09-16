import { NextResponse } from "next/server";
import { resolveAdminActor } from "@/lib/auth/admins";
import { requireAdminSession } from "@/lib/auth/session";
import { getManagedCampaign } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { uploadVoicemailObject } from "@/lib/campaigns/voicemail";
import {
  isFileLike,
  parseConditionInput,
} from "@/lib/campaigns/voicemail-condition-input";
import { SupabaseCampaignVoicemailRepository } from "@/lib/campaigns/voicemail-repository";
import { createVoicemail, VoicemailServiceError } from "@/lib/campaigns/voicemail-service";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await requireAdminSession();
    const actor = await resolveAdminActor(session);
    const { id } = await params;
    await getManagedCampaign(id, actor, new SupabaseCampaignRepository());

    const formData = await request.formData();

    const uploaded = formData.get("file");
    if (!isFileLike(uploaded)) {
      return NextResponse.json({ error: "Choose an MP3 file to upload." }, { status: 400 });
    }

    const label = String(formData.get("label") || "").trim();
    if (!label) {
      return NextResponse.json({ error: "Give this recording a name." }, { status: 400 });
    }

    const parsed = parseConditionInput(formData);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 });
    }

    const created = await createVoicemail(
      { campaignId: id, label, ...parsed.condition },
      new SupabaseCampaignVoicemailRepository(),
    );

    // The row exists before its audio does. A failed upload leaves a row the
    // admin page marks "No MP3 uploaded", which is recoverable with Replace
    // MP3 -- better than an orphaned object with no row pointing at it.
    const file = new File([await uploaded.arrayBuffer()], uploaded.name, { type: uploaded.type });
    await uploadVoicemailObject(created.objectPath, file);

    return NextResponse.json({ voicemail: created });
  } catch (error) {
    if (error instanceof VoicemailServiceError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return safeErrorResponse(error);
  }
}
