import { CALLBACK_DAYS, CALLBACK_TIMES } from "@/lib/contacts/domain";
import type { ContactInteraction } from "@/lib/contacts/domain";
import { QomonApiError, type QomonClient, type QomonSupportLevelTarget } from "@/lib/qomon/client";

export const OUTCOME_TAG_LABELS: Record<ContactInteraction["outcome"], string> = {
  reached: "contacted",
  voicemail: "left voicemail",
  no_answer: "contacted - no response",
  wrong_number: "wrong number",
  do_not_call: "do not call",
};

export const UPDATE_NEEDED_TAG_LABEL = "update needed";
export const CALLBACK_REQUESTED_TAG_LABEL = "callback requested";

const CALLBACK_DAY_LABELS: Record<(typeof CALLBACK_DAYS)[number], string> = {
  monday: "Mon",
  tuesday: "Tue",
  wednesday: "Wed",
  thursday: "Thu",
  friday: "Fri",
  saturday: "Sat",
  sunday: "Sun",
};

const CALLBACK_TIME_LABELS: Record<(typeof CALLBACK_TIMES)[number], string> = {
  morning: "mornings",
  afternoon: "afternoons",
  evening: "evenings",
};

// Canonicalizes to week/day order regardless of the order the volunteer
// checked the boxes in, so the Qomon note always reads naturally.
function buildCallbackSummary(interaction: ContactInteraction): string {
  if (interaction.callbackDays.length === 0 && interaction.callbackTimes.length === 0) {
    return "Callback requested: any time";
  }
  const days = CALLBACK_DAYS.filter((day) => interaction.callbackDays.includes(day)).map(
    (day) => CALLBACK_DAY_LABELS[day],
  );
  const times = CALLBACK_TIMES.filter((time) => interaction.callbackTimes.includes(time)).map(
    (time) => CALLBACK_TIME_LABELS[time],
  );
  return `Callback requested: ${[days.join(", "), times.join(", ")].filter(Boolean).join(" ")}`;
}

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
    interaction.callbackRequested ? buildCallbackSummary(interaction) : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join("\n\n") : null;
}

export async function syncInteractionToQomon(
  interaction: ContactInteraction,
  qomonContactId: number,
  targets: SyncTargets,
  client: QomonClient,
  tagCache: TagCache,
  supportLevelTarget: QomonSupportLevelTarget | null,
  log: QomonSyncLogWriter,
): Promise<void> {
  if (targets.interaction) {
    try {
      const tagIds = [await tagCache.getTagId(OUTCOME_TAG_LABELS[interaction.outcome])];
      if (interaction.updateNeeded) {
        tagIds.push(await tagCache.getTagId(UPDATE_NEEDED_TAG_LABEL));
      }
      if (interaction.callbackRequested) {
        tagIds.push(await tagCache.getTagId(CALLBACK_REQUESTED_TAG_LABEL));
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
    if (supportLevelTarget !== null) {
      try {
        await client.updateSupportLevel(qomonContactId, supportLevelTarget);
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
      // in qomon_support_levels, or that row predates the form id/value
      // columns and hasn't been refreshed, so there's nothing to send.
      // Record this as a failed attempt (rather than doing nothing) so it
      // shows up in qomon_sync_log instead of being a silent, invisible
      // gap — see Task 12 review Finding 1.
      await log.recordAttempt({
        contactInteractionId: interaction.id,
        target: "support_level",
        success: false,
        httpStatus: null,
        errorMessage: `No Qomon form value for support level "${interaction.supportLevel}"`,
      });
    }
  }
}
