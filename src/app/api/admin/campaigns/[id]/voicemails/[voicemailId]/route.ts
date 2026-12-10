import { NextResponse } from "next/server";
import { requireStaff } from "@/lib/auth/guards";
import { getCampaignForSettings } from "@/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";
import { deleteVoicemailObject, uploadVoicemailObject } from "@/phonebank/lib/campaigns/voicemail";
import {
  isFileLike,
  parseConditionInput,
  type ParsedCondition,
} from "@/phonebank/lib/campaigns/voicemail-condition-input";
import { voicemailFileError } from "@/phonebank/lib/campaigns/voicemail-file";
import { SupabaseCampaignVoicemailRepository } from "@/phonebank/lib/campaigns/voicemail-repository";
import {
  deleteVoicemail,
  updateVoicemailCondition,
} from "@/phonebank/lib/campaigns/voicemail-service";
import { safeErrorResponse } from "@/app/api/http-error";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string; voicemailId: string }> },
) {
  try {
    const actor = await requireStaff();
    const { id, voicemailId } = await params;
    await getCampaignForSettings(id, actor, new SupabaseCampaignRepository());

    const repository = new SupabaseCampaignVoicemailRepository();
    const existing = await repository.findById(voicemailId);
    // Guards against editing another campaign's recording by id, which
    // getCampaignForSettings alone would not catch.
    if (!existing || existing.campaignId !== id) {
      return NextResponse.json({ error: "That recording could not be found." }, { status: 404 });
    }

    const formData = await request.formData();

    // Before any write, so a rejected MP3 doesn't leave other changes behind.
    const uploaded = formData.get("file");
    const problem = isFileLike(uploaded) ? voicemailFileError(uploaded) : null;
    if (problem) return NextResponse.json({ error: problem }, { status: 400 });

    // Editing the rule matters because re-creating the recording would mean
    // re-uploading the MP3 -- the object is deleted along with its row.
    // Absent field => no condition change requested; an explicit empty
    // matchField would mean "make this the default", which the service
    // rejects unless it is the only recording.
    //
    // Parsed and validated here, before any write, so a request bundling a
    // valid label with an invalid matchField fails clean: nothing is
    // committed and the caller doesn't see a 400 after a label change has
    // already landed.
    let parsedCondition: ParsedCondition | null = null;
    if (formData.has("matchField")) {
      const parsed = parseConditionInput(formData);
      if (!parsed.ok) {
        return NextResponse.json({ error: parsed.error }, { status: 400 });
      }
      parsedCondition = parsed.condition;
    }

    // The condition update runs first because updateVoicemailCondition still
    // has its own invariant checks (e.g. rejecting a rule on the campaign's
    // sole default) that only throw once it actually runs -- parsing above
    // can't catch those. Running it before the label write means a rejected
    // condition never leaves a rename committed behind it.
    if (parsedCondition) {
      await updateVoicemailCondition(voicemailId, parsedCondition, repository);
    }

    const label = formData.get("label");
    if (typeof label === "string" && label.trim()) {
      await repository.updateLabel(voicemailId, label.trim());
    }

    if (isFileLike(uploaded)) {
      // Writes to the row's existing path, so the rule and its audio stay
      // bound together across a replacement.
      const file = new File([await uploaded.arrayBuffer()], uploaded.name, { type: uploaded.type });
      await uploadVoicemailObject(existing.objectPath, file);
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string; voicemailId: string }> },
) {
  try {
    const actor = await requireStaff();
    const { id, voicemailId } = await params;
    await getCampaignForSettings(id, actor, new SupabaseCampaignRepository());

    const repository = new SupabaseCampaignVoicemailRepository();
    const existing = await repository.findById(voicemailId);
    // getCampaignForSettings only authorises the campaign in the URL. Without
    // this, an owner of campaign A could delete campaign B's recording by
    // pairing A's id with B's voicemailId -- deleteVoicemail and the
    // storage client below both operate on voicemailId alone.
    if (!existing || existing.campaignId !== id) {
      return NextResponse.json({ error: "That recording could not be found." }, { status: 404 });
    }

    const removed = await deleteVoicemail(voicemailId, repository);
    // The row goes before the object, so a storage failure leaves an orphaned
    // object rather than a row pointing at nothing.
    await deleteVoicemailObject(removed.objectPath);

    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
