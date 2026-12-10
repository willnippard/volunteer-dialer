import { after } from "next/server";
import { requireVolunteerIdentity } from "@/phonebank/lib/guards";
import { submitInteraction } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";
import { createQomonClient } from "@/lib/qomon/client";
import { syncInteractionToQomon } from "@/lib/qomon/sync";
import { SupabaseQomonSyncRepository } from "@/lib/qomon/supabase-sync-repository";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { ref } = await requireVolunteerIdentity();
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as
      | {
          outcome?: unknown;
          notes?: unknown;
          supportLevel?: unknown;
          callId?: unknown;
          updateNeeded?: unknown;
          updateNeededNotes?: unknown;
          callbackRequested?: unknown;
          callbackDays?: unknown;
          callbackTimes?: unknown;
          dataTeamNotes?: unknown;
        }
      | null;

    const stringArray = (value: unknown): string[] | undefined =>
      Array.isArray(value) && value.every((item) => typeof item === "string") ? value : undefined;

    const interaction = await submitInteraction(
      {
        contactId: id,
        volunteer: ref,
        outcome: typeof body?.outcome === "string" ? body.outcome : "",
        notes: typeof body?.notes === "string" ? body.notes : undefined,
        supportLevel: typeof body?.supportLevel === "string" ? body.supportLevel : undefined,
        callId: typeof body?.callId === "string" ? body.callId : undefined,
        updateNeeded: body?.updateNeeded === true,
        updateNeededNotes:
          typeof body?.updateNeededNotes === "string" ? body.updateNeededNotes : undefined,
        callbackRequested: body?.callbackRequested === true,
        callbackDays: stringArray(body?.callbackDays),
        callbackTimes: stringArray(body?.callbackTimes),
        dataTeamNotes: typeof body?.dataTeamNotes === "string" ? body.dataTeamNotes : undefined,
      },
      new SupabaseContactRepository(),
    );

    // Best-effort Qomon sync. This runs after the response has already been
    // sent so a slow or failing Qomon API never delays or fails the
    // volunteer's feedback submission; the cron retry route picks up
    // anything that doesn't succeed here.
    after(async () => {
      try {
        const client = await createQomonClient(ref.orgId);
        // No Qomon key for this organization yet: the interaction is saved
        // and the retry run picks it up once one is set.
        if (!client) return;
        const syncRepository = new SupabaseQomonSyncRepository(client, ref.orgId);

        // Demo campaigns opt out: practice calls never reach the real CRM.
        // Checked before getQomonContactId so this returns silently rather
        // than through the "no qomon contact id" branch below, which logs an
        // error -- every demo call would otherwise look like a fault. The
        // retry cron excludes these interactions from its pool too.
        if (!(await syncRepository.campaignSyncsToQomon(interaction.campaignId))) return;

        const qomonContactId = await syncRepository.getQomonContactId(interaction.contactId);
        if (qomonContactId !== null) {
          const supportLevelTarget = interaction.supportLevel
            ? await syncRepository.getSupportLevelTarget(interaction.supportLevel)
            : null;
          await syncInteractionToQomon(
            interaction,
            qomonContactId,
            { interaction: true, supportLevel: interaction.supportLevel !== null },
            client,
            syncRepository,
            supportLevelTarget,
            syncRepository,
          );
        } else {
          // No Qomon contact resolved for this contact yet. Not an error by
          // itself (the contact may simply not be synced from Qomon), but
          // logged so a contact that should have a qomon_id doesn't silently
          // never sync. The cron retry route will keep retrying this on its
          // own schedule.
          console.error(
            `[qomon-sync] no qomon contact id for contact ${interaction.contactId} (interaction ${interaction.id}); skipping sync`,
          );
        }
      } catch (error) {
        // The cron retry route will pick this interaction back up via
        // SupabaseQomonSyncRepository.listUnsyncedInteractions, but log here
        // too: this can catch failures outside syncInteractionToQomon's own
        // per-target error handling (e.g. createQomonClient() failing to read
        // the organization's credentials, or a DB error inside
        // getQomonContactId/getSupportLevelTarget), which would otherwise
        // leave no trace anywhere.
        console.error(
          `[qomon-sync] background sync failed for interaction ${interaction.id} (contact ${interaction.contactId})`,
          error,
        );
      }
    });

    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
