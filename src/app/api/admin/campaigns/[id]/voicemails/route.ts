import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth/guards";
import { getCampaignForSettings } from "@/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";
import { uploadVoicemailObject } from "@/phonebank/lib/campaigns/voicemail";
import {
  isFileLike,
  parseConditionInput,
} from "@/phonebank/lib/campaigns/voicemail-condition-input";
import { voicemailFileError } from "@/phonebank/lib/campaigns/voicemail-file";
import { SupabaseCampaignVoicemailRepository } from "@/phonebank/lib/campaigns/voicemail-repository";
import { createVoicemail } from "@/phonebank/lib/campaigns/voicemail-service";
import { safeErrorResponse } from "@/app/api/http-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireStaff();
    const { id } = await params;
    await getCampaignForSettings(id, actor, new SupabaseCampaignRepository());

    const formData = await request.formData();

    const uploaded = formData.get("file");
    if (!isFileLike(uploaded)) {
      return NextResponse.json({ error: "Choose an MP3 file to upload." }, { status: 400 });
    }
    const problem = voicemailFileError(uploaded);
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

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
    return safeErrorResponse(error);
  }
}
