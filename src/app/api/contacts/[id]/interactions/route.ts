import { after } from "next/server";
import { requireSession } from "@/lib/auth/session";
import { submitInteraction } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";
import { createQomonClient } from "@/lib/qomon/client";
import { syncInteractionToQomon } from "@/lib/qomon/sync";
import { SupabaseQomonSyncRepository } from "@/lib/qomon/supabase-sync-repository";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireSession();
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as
      | { outcome?: unknown; notes?: unknown; supportLevel?: unknown; callId?: unknown }
      | null;

    const interaction = await submitInteraction(
      {
        contactId: id,
        volunteerName: user.name,
        outcome: typeof body?.outcome === "string" ? body.outcome : "",
        notes: typeof body?.notes === "string" ? body.notes : undefined,
        supportLevel: typeof body?.supportLevel === "string" ? body.supportLevel : undefined,
        callId: typeof body?.callId === "string" ? body.callId : undefined,
      },
      new SupabaseContactRepository(),
    );

    // Best-effort Qomon sync. This runs after the response has already been
    // sent so a slow or failing Qomon API never delays or fails the
    // volunteer's feedback submission; the cron retry route picks up
    // anything that doesn't succeed here.
    after(async () => {
      try {
        const client = createQomonClient();
        const syncRepository = new SupabaseQomonSyncRepository(client);
        const qomonContactId = await syncRepository.getQomonContactId(interaction.contactId);
        if (qomonContactId !== null) {
          const supportLevelOptionId = interaction.supportLevel
            ? await syncRepository.getSupportLevelOptionId(interaction.supportLevel)
            : null;
          await syncInteractionToQomon(
            interaction,
            qomonContactId,
            { interaction: true, supportLevel: interaction.supportLevel !== null },
            client,
            syncRepository,
            supportLevelOptionId,
            syncRepository,
          );
        }
      } catch {
        // Swallow: the cron retry route will pick this interaction back up
        // via SupabaseQomonSyncRepository.listUnsyncedInteractions.
      }
    });

    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
