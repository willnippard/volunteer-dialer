import { createClient } from "@supabase/supabase-js";
import { promoteToSuperAdmin } from "../src/lib/auth/admins";
import { hashPassword } from "../src/lib/auth/password";
import { CALL_SCRIPT } from "../src/lib/call-script";
import { slugify } from "../src/lib/campaigns/domain";

async function main() {
  const [campaignName, adminName] = process.argv.slice(2);
  if (!campaignName || !adminName) {
    console.error('Usage: npm run backfill-campaign -- "Campaign Name" "Existing Admin Name"');
    process.exit(1);
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const dialerPassword = process.env.DIALER_PASSWORD;
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in the environment.");
    process.exit(1);
  }
  if (!dialerPassword) {
    console.error(
      "Missing DIALER_PASSWORD in the environment — it becomes the new campaign's volunteer password.",
    );
    process.exit(1);
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: adminRow, error: adminLookupError } = await admin
    .from("admins")
    .select("id, name")
    .eq("name_normalized", adminName.trim().toLowerCase())
    .maybeSingle();
  if (adminLookupError) {
    console.error(`Failed to look up admin "${adminName}": ${adminLookupError.message}`);
    process.exit(1);
  }
  if (!adminRow) {
    console.error(`No admin found named "${adminName}". Create one first with npm run create-admin.`);
    process.exit(1);
  }

  try {
    await promoteToSuperAdmin(adminRow.id);
  } catch (error) {
    console.error(
      `Failed to promote "${adminRow.name}" to super-admin: ${error instanceof Error ? error.message : error}`,
    );
    process.exit(1);
  }

  // slugify() returns "" for a name with no alphanumerics at all, which the
  // campaigns table won't accept, so keep a fallback.
  const slugBase = slugify(campaignName) || "campaign";

  const { data: campaign, error: campaignError } = await admin
    .from("campaigns")
    .insert({
      name: campaignName.trim(),
      slug: slugBase,
      volunteer_password_hash: await hashPassword(dialerPassword),
      call_script: CALL_SCRIPT,
    })
    .select("id, slug")
    .single();
  if (campaignError || !campaign) {
    console.error(`Failed to create campaign: ${campaignError?.message || "no record returned"}`);
    process.exit(1);
  }

  const { error: ownerError } = await admin
    .from("campaign_owners")
    .insert({ campaign_id: campaign.id, admin_id: adminRow.id });
  if (ownerError) {
    console.error(`Failed to add "${adminRow.name}" as owner: ${ownerError.message}`);
    process.exit(1);
  }

  const voicemailBucket = process.env.SUPABASE_VOICEMAIL_BUCKET?.trim() || "voicemail";
  const voicemailObject = process.env.SUPABASE_VOICEMAIL_OBJECT?.trim() || "central.mp3";
  const { data: existingVoicemail, error: downloadError } = await admin.storage
    .from(voicemailBucket)
    .download(voicemailObject);
  if (downloadError) {
    console.warn(
      `No existing voicemail found at ${voicemailBucket}/${voicemailObject} (${downloadError.message}) — skipping voicemail copy.`,
    );
  } else {
    const { error: uploadError } = await admin.storage
      .from(voicemailBucket)
      .upload(`${campaign.id}.mp3`, existingVoicemail, { contentType: "audio/mpeg", upsert: true });
    if (uploadError) {
      console.error(`Failed to copy the voicemail to the new campaign: ${uploadError.message}`);
      process.exit(1);
    }
    console.log(`Copied the existing voicemail to ${campaign.id}.mp3.`);
  }

  const tables = ["contacts", "call_audit", "contact_interactions"] as const;
  for (const table of tables) {
    const { error: backfillError, count } = await admin
      .from(table)
      .update({ campaign_id: campaign.id }, { count: "exact" })
      .is("campaign_id", null);
    if (backfillError) {
      console.error(`Failed to backfill ${table}: ${backfillError.message}`);
      process.exit(1);
    }
    console.log(`Backfilled ${count ?? 0} row(s) in ${table}.`);
  }

  console.log(`Campaign "${campaign.slug}" is ready. "${adminRow.name}" is now a super-admin and owner.`);
}

void main();
