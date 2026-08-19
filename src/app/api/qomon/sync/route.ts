import { getCronConfig } from "@/lib/config";
import { createQomonClient } from "@/lib/qomon/client";
import { syncInteractionToQomon } from "@/lib/qomon/sync";
import { SupabaseQomonSyncRepository } from "@/lib/qomon/supabase-sync-repository";

export async function POST(request: Request) {
  const { cronSecret } = getCronConfig();
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const client = createQomonClient();
  const syncRepository = new SupabaseQomonSyncRepository(client);
  const pending = await syncRepository.listUnsyncedInteractions();

  for (const entry of pending) {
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
    );
  }

  const levels = await client.listSupportLevels();
  await syncRepository.refreshSupportLevels(levels);

  return Response.json({ retried: pending.length }, { headers: { "Cache-Control": "no-store" } });
}
