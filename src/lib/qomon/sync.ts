import { getOutcomeTag, type CampaignFormConfig, type CustomFieldAnswer } from "@/lib/campaigns/form-config";
import type { ContactInteraction } from "@/lib/contacts/domain";
import { QomonApiError, type QomonClient } from "@/lib/qomon/client";

export const UPDATE_NEEDED_TAG_LABEL = "update needed";

export interface SyncTargets {
  interaction: boolean;
  supportLevel: boolean;
}

export interface QomonSyncLogWriter {
  recordAttempt(input: {
    contactInteractionId: string;
    target: "interaction" | "support_level";
    success: boolean;
    httpStatus: number | null;
    errorMessage: string | null;
  }): Promise<void>;
}

export interface TagCache {
  getTagId(label: string): Promise<number>;
}

function formatCustomAnswerValue(answer: CustomFieldAnswer): string {
  if (typeof answer.value === "boolean") return answer.value ? "Yes" : "No";
  if (Array.isArray(answer.value)) return answer.value.join(", ");
  return answer.value;
}

// The interaction comment is the only place a Qomon reviewer sees this
// call's context, so fold in what the volunteer assessed during it (support
// level, update-needed, and any campaign-defined custom questions) rather
// than leaving those as silent field changes with no note explaining them.
function buildInteractionNotes(interaction: ContactInteraction): string | null {
  const parts = [
    interaction.notes,
    interaction.supportLevel ? `Support level: ${interaction.supportLevel}` : null,
    interaction.updateNeeded
      ? interaction.updateNeededNotes
        ? `Update needed: ${interaction.updateNeededNotes}`
        : "Update needed"
      : null,
    ...interaction.customFieldAnswers.map(
      (answer) => `${answer.label}: ${formatCustomAnswerValue(answer)}`,
    ),
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join("\n\n") : null;
}

export async function syncInteractionToQomon(
  interaction: ContactInteraction,
  qomonContactId: number,
  targets: SyncTargets,
  client: QomonClient,
  tagCache: TagCache,
  supportLevelOptionId: number | null,
  log: QomonSyncLogWriter,
  formConfig: CampaignFormConfig,
): Promise<void> {
  if (targets.interaction) {
    try {
      const tagIds = [await tagCache.getTagId(getOutcomeTag(interaction.outcome, formConfig))];
      if (interaction.updateNeeded) {
        tagIds.push(await tagCache.getTagId(UPDATE_NEEDED_TAG_LABEL));
      }
      await client.logInteraction(qomonContactId, {
        outcome: interaction.outcome,
        notes: buildInteractionNotes(interaction),
        volunteerName: interaction.volunteerName,
        occurredAt: new Date(interaction.createdAt),
        tagIds,
      });
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "interaction",
        success: true,
        httpStatus: null,
        errorMessage: null,
      });
    } catch (error) {
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "interaction",
        success: false,
        httpStatus: error instanceof QomonApiError ? error.status : null,
        errorMessage: error instanceof Error ? error.message : "Unknown error",
      });
    }
  }

  if (targets.supportLevel) {
    if (supportLevelOptionId !== null) {
      try {
        await client.updateSupportLevel(qomonContactId, supportLevelOptionId);
        await log.recordAttempt({
          contactInteractionId: interaction.id,
          target: "support_level",
          success: true,
          httpStatus: null,
          errorMessage: null,
        });
      } catch (error) {
        await log.recordAttempt({
          contactInteractionId: interaction.id,
          target: "support_level",
          success: false,
          httpStatus: error instanceof QomonApiError ? error.status : null,
          errorMessage: error instanceof Error ? error.message : "Unknown error",
        });
      }
    } else {
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "support_level",
        success: false,
        httpStatus: null,
        errorMessage: `No matching qomon_support_levels row for label "${interaction.supportLevel}"`,
      });
    }
  }
}
