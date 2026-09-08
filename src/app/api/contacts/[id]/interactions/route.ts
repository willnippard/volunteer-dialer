import { after } from "next/server";
import { requireVolunteerSession } from "@/lib/auth/session";
import { getCampaignOrThrow } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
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
    const user = await requireVolunteerSession();
    const { id } = await params;
    const body = (await request.json().catch(() => null)) as
      | {
          outcome?: unknown;
          notes?: unknown;
          supportLevel?: unknown;
          callId?: unknown;
          updateNeeded?: unknown;
          updateNeededNotes?: unknown;
          dataTeamNotes?: unknown;
          customAnswers?: unknown;
        }
      | null;

    const campaign = await getCampaignOrThrow(user.campaignId, new SupabaseCampaignRepository());

    const interaction = await submitInteraction(
      {
        contactId: id,
        campaignId: user.campaignId,
        volunteerName: user.name,
        outcome: typeof body?.outcome === "string" ? body.outcome : "",
        formConfig: campaign.formConfig,
        notes: typeof body?.notes === "string" ? body.notes : undefined,
        supportLevel: typeof body?.supportLevel === "string" ? body.supportLevel : undefined,
        callId: typeof body?.callId === "string" ? body.callId : undefined,
        updateNeeded: body?.updateNeeded === true,
        updateNeededNotes:
          typeof body?.updateNeededNotes === "string" ? body.updateNeededNotes : undefined,
        dataTeamNotes: typeof body?.dataTeamNotes === "string" ? body.dataTeamNotes : undefined,
        customAnswers: Array.isArray(body?.customAnswers)
          ? body.customAnswers.filter(
              (entry): entry is { fieldId: unknown; value: unknown } =>
                typeof entry === "object" && entry !== null,
            )
          : undefined,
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
            campaign.formConfig,
          );
        } else {
          console.error(
            `[qomon-sync] no qomon contact id for contact ${interaction.contactId} (interaction ${interaction.id}); skipping sync`,
          );
        }
      } catch (error) {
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
