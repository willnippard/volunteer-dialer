import { getCronConfig } from "@/lib/config";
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

  // Refresh before retrying, so the retries below see each level's current
  // form id and value. A failed refresh shouldn't block the retries: the
  // stored levels are still usable, and anything unresolvable is logged.
  try {
    await syncRepository.refreshSupportLevels(await client.listSupportLevels());
  } catch (error) {
    console.error("[qomon-sync] support level refresh failed", error);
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

  return Response.json({ retried: pending.length }, { headers: { "Cache-Control": "no-store" } });
}

// The Vercel schedule calls this with POST (and sends CRON_SECRET as the
// bearer token). GET is kept so it can still be triggered by hand.
export async function GET(request: Request) {
  return retryUnsyncedInteractions(request);
}

export async function POST(request: Request) {
  return retryUnsyncedInteractions(request);
}
