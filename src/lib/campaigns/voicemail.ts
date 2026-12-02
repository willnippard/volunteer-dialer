import { getVoicemailBucket } from "@/lib/config";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

export function voicemailObjectPath(campaignId: string): string {
  return `${campaignId}.mp3`;
}

export async function hasCampaignVoicemail(campaignId: string): Promise<boolean> {
  const supabase = createAdminSupabaseClient();
  const voicemailBucket = getVoicemailBucket();
  const objectPath = voicemailObjectPath(campaignId);
  const { data, error } = await supabase.storage.from(voicemailBucket).list("", { search: objectPath });
  if (error) return false;
  return (data || []).some((file) => file.name === objectPath);
}

export async function createCampaignVoicemailSignedUrl(campaignId: string): Promise<string | null> {
  const supabase = createAdminSupabaseClient();
  const voicemailBucket = getVoicemailBucket();
  const { data, error } = await supabase.storage
    .from(voicemailBucket)
    .createSignedUrl(voicemailObjectPath(campaignId), 600);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

export async function uploadCampaignVoicemail(campaignId: string, file: Blob): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const voicemailBucket = getVoicemailBucket();
  const { error } = await supabase.storage
    .from(voicemailBucket)
    .upload(voicemailObjectPath(campaignId), file, { contentType: "audio/mpeg", upsert: true });
  if (error) throw new Error(`Failed to upload voicemail: ${error.message}`);
}
