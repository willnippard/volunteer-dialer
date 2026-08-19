import type { ContactInteraction } from "@/lib/contacts/domain";
import { QomonApiError, type QomonClient } from "@/lib/qomon/client";

export const OUTCOME_TAG_LABELS: Record<ContactInteraction["outcome"], string> = {
  reached: "contacted",
  voicemail: "left voicemail",
  no_answer: "contacted - no response",
  wrong_number: "wrong number",
  do_not_call: "do not call",
};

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

// The interaction comment is the only place a Qomon reviewer sees this
// call's context, so fold in what the volunteer assessed during it (right
// now, just the support level) rather than leaving that as a silent field
// change with no note explaining it. Phrased as "Support level: X" (not
// "updated to X") because this only reports what the volunteer selected --
// it says nothing about whether the separate updateSupportLevel sync below
// actually succeeded, which can fail or retry independently.
function buildInteractionNotes(interaction: ContactInteraction): string | null {
  const parts = [
    interaction.notes,
    interaction.supportLevel ? `Support level: ${interaction.supportLevel}` : null,
    interaction.updateNeeded
      ? interaction.updateNeededNotes
        ? `Update needed: ${interaction.updateNeededNotes}`
        : "Update needed"
      : null,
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
): Promise<void> {
  if (targets.interaction) {
    try {
      const tagIds = [await tagCache.getTagId(OUTCOME_TAG_LABELS[interaction.outcome])];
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
      // The volunteer's submitted support-level label has no matching row
      // in qomon_support_levels, so there's no Qomon option id to send.
      // Record this as a failed attempt (rather than doing nothing) so it
      // shows up in qomon_sync_log instead of being a silent, invisible
      // gap — see Task 12 review Finding 1.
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
