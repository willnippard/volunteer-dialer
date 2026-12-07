import { getCronConfig } from "@/lib/config";
import { SupabaseOrganizationRepository } from "@/lib/organizations/supabase-repository";
import { createQomonClient, type QomonClient } from "@/lib/qomon/client";
import { syncInteractionToQomon } from "@/lib/qomon/sync";
import { SupabaseQomonSyncRepository } from "@/lib/qomon/supabase-sync-repository";

// One organization's pass: refresh its support levels, then retry what's
// still unsynced, all with its own Qomon key.
async function syncOrganization(orgId: string, client: QomonClient): Promise<number> {
  const syncRepository = new SupabaseQomonSyncRepository(client, orgId);

  // Refresh before retrying, so the retries below see each level's current
  // form id and value. A failed refresh shouldn't block the retries: the
  // stored levels are still usable, and anything unresolvable is logged.
  try {
    await syncRepository.refreshSupportLevels(await client.listSupportLevels());
  } catch (error) {
    console.error(`[qomon-sync] support level refresh failed for organization ${orgId}`, error);
  }

  const pending = await syncRepository.listUnsyncedInteractions();

  for (const entry of pending) {
    const qomonContactId = await syncRepository.getQomonContactId(entry.interaction.contactId);
    if (qomonContactId === null) continue;
    const supportLevelTarget = entry.interaction.supportLevel
      ? await syncRepository.getSupportLevelTarget(entry.interaction.supportLevel)
      : null;
    await syncInteractionToQomon(
      entry.interaction,
      qomonContactId,
      { interaction: entry.needsInteractionSync, supportLevel: entry.needsSupportLevelSync },
      client,
      syncRepository,
      supportLevelTarget,
      syncRepository,
    );
  }

  return pending.length;
}

async function retryUnsyncedInteractions(request: Request) {
  const { cronSecret } = getCronConfig();
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const organizations = await new SupabaseOrganizationRepository().listAll();
  const results: Array<{ organization: string; retried?: number; skipped?: string; failed?: string }> = [];

  // One organization failing -- a revoked key, Qomon down for that account --
  // mustn't stop the others from syncing.
  for (const organization of organizations) {
    try {
      const client = await createQomonClient(organization.id);
      if (!client) {
        results.push({ organization: organization.slug, skipped: "no Qomon key" });
        continue;
      }
      results.push({ organization: organization.slug, retried: await syncOrganization(organization.id, client) });
    } catch (error) {
      console.error(`[qomon-sync] sync failed for organization ${organization.slug}`, error);
      results.push({ organization: organization.slug, failed: error instanceof Error ? error.message : "error" });
    }
  }

  return Response.json({ organizations: results }, { headers: { "Cache-Control": "no-store" } });
}

// The Vercel schedule calls this with POST (and sends CRON_SECRET as the
// bearer token). GET is kept so it can still be triggered by hand.
export async function GET(request: Request) {
  return retryUnsyncedInteractions(request);
}

export async function POST(request: Request) {
  return retryUnsyncedInteractions(request);
}
