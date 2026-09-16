import { getServerConfig } from "@/lib/config";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

// Recordings created from here on are namespaced under the campaign. The
// object keys on the RECORDING's id, never on a condition: the MP3 is the
// durable artifact and conditions are metadata that gets edited, so keying
// on a condition would orphan the audio on every rule edit.
export function newVoicemailObjectPath(campaignId: string, voicemailId: string): string {
  return `${campaignId}/${voicemailId}.mp3`;
}

// What every campaign's recording was called before conditional voicemails.
// Rows seeded by the migration keep this path, so no storage object moves.
export function legacyVoicemailObjectPath(campaignId: string): string {
  return `${campaignId}.mp3`;
}

export async function createVoicemailSignedUrl(objectPath: string): Promise<string | null> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const { data, error } = await supabase.storage.from(voicemailBucket).createSignedUrl(objectPath, 600);
  if (error || !data?.signedUrl) return null;
  return data.signedUrl;
}

export async function uploadVoicemailObject(objectPath: string, file: Blob): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const { error } = await supabase.storage
    .from(voicemailBucket)
    .upload(objectPath, file, { contentType: "audio/mpeg", upsert: true });
  if (error) throw new Error(`Failed to upload voicemail: ${error.message}`);
}

export async function deleteVoicemailObject(objectPath: string): Promise<void> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const { error } = await supabase.storage.from(voicemailBucket).remove([objectPath]);
  if (error) throw new Error(`Failed to delete voicemail: ${error.message}`);
}

// Which of this campaign's recordings actually have an MP3 behind them. Rows
// are seeded unconditionally by the migration, so a campaign that never
// uploaded one has a row pointing at nothing -- the admin page uses this to
// say so. Two reads: the campaign's own folder, plus the legacy root object.
export async function listExistingVoicemailObjects(campaignId: string): Promise<Set<string>> {
  const supabase = createAdminSupabaseClient();
  const { voicemailBucket } = getServerConfig();
  const present = new Set<string>();

  const { data: folder } = await supabase.storage.from(voicemailBucket).list(campaignId);
  for (const file of folder || []) {
    present.add(`${campaignId}/${file.name}`);
  }

  const legacy = legacyVoicemailObjectPath(campaignId);
  const { data: root } = await supabase.storage.from(voicemailBucket).list("", { search: legacy });
  if ((root || []).some((file) => file.name === legacy)) {
    present.add(legacy);
  }

  return present;
}
