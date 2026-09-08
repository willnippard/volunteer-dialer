import type { Campaign } from "@/lib/campaigns/domain";
import { getCronConfig } from "@/lib/config";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { createQomonClient } from "@/lib/qomon/client";
import { syncInteractionToQomon } from "@/lib/qomon/sync";
import { SupabaseQomonSyncRepository } from "@/lib/qomon/supabase-sync-repository";

async function retryUnsyncedInteractions(request: Request) {
  const { cronSecret } = getCronConfig();
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const client = createQomonClient();
  const syncRepository = new SupabaseQomonSyncRepository(client);
  const campaignRepository = new SupabaseCampaignRepository();
  const campaignCache = new Map<string, Campaign | null>();

  async function getCampaign(campaignId: string): Promise<Campaign | null> {
    if (!campaignCache.has(campaignId)) {
      campaignCache.set(campaignId, await campaignRepository.findById(campaignId));
    }
    return campaignCache.get(campaignId) ?? null;
  }

  const pending = await syncRepository.listUnsyncedInteractions();

  for (const entry of pending) {
    const campaign = await getCampaign(entry.interaction.campaignId);
    if (!campaign) {
      console.error(
        `[qomon-sync] no campaign found for interaction ${entry.interaction.id} (campaign ${entry.interaction.campaignId}); skipping`,
      );
      continue;
    }
    const qomonContactId = await syncRepository.getQomonContactId(entry.interaction.contactId);
    if (qomonContactId === null) continue;
    const supportLevelOptionId = entry.interaction.supportLevel
      ? await syncRepository.getSupportLevelOptionId(entry.interaction.supportLevel)
      : null;
    await syncInteractionToQomon(
      entry.interaction,
      qomonContactId,
      { interaction: entry.needsInteractionSync, supportLevel: entry.needsSupportLevelSync },
      client,
      syncRepository,
      supportLevelOptionId,
      syncRepository,
      campaign.formConfig,
    );
  }

  const levels = await client.listSupportLevels();
  await syncRepository.refreshSupportLevels(levels);

  return Response.json({ retried: pending.length }, { headers: { "Cache-Control": "no-store" } });
}

// Vercel Cron invokes scheduled routes with GET. POST is also exported so the
// route can still be triggered manually (e.g. via curl) the same way as the
// scheduler.
export async function GET(request: Request) {
  return retryUnsyncedInteractions(request);
}

export async function POST(request: Request) {
  return retryUnsyncedInteractions(request);
}
