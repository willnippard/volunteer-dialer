import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";
import type { QomonClient, QomonSupportLevelOption } from "@/lib/qomon/client";
import type { QomonSyncLogWriter, TagCache } from "@/lib/qomon/sync";

interface InteractionRow {
  id: string;
  contact_id: string;
  call_id: string | null;
  volunteer_name: string;
  outcome: ContactOutcome;
  notes: string | null;
  support_level: string | null;
  created_at: string;
}

function toInteraction(row: InteractionRow): ContactInteraction {
  return {
    id: row.id,
    contactId: row.contact_id,
    callId: row.call_id,
    volunteerName: row.volunteer_name,
    outcome: row.outcome,
    notes: row.notes,
    supportLevel: row.support_level,
    createdAt: row.created_at,
  };
}

export interface UnsyncedInteraction {
  interaction: ContactInteraction;
  needsInteractionSync: boolean;
  needsSupportLevelSync: boolean;
}

export class SupabaseQomonSyncRepository implements TagCache, QomonSyncLogWriter {
  private readonly admin = createAdminSupabaseClient();

  constructor(private readonly qomonClient: QomonClient) {}

  async getTagId(label: string): Promise<number> {
    const { data, error } = await this.admin
      .from("qomon_interaction_tags")
      .select("qomon_tag_id")
      .eq("label", label)
      .maybeSingle();
    if (error) throw error;
    if (data) return data.qomon_tag_id as number;

    const created = await this.qomonClient.findOrCreateTag(label);
    const { error: upsertError } = await this.admin
      .from("qomon_interaction_tags")
      .upsert({ label, qomon_tag_id: created.id }, { onConflict: "label" });
    if (upsertError) throw upsertError;
    return created.id;
  }

  async recordAttempt(input: {
    contactInteractionId: string;
    target: "interaction" | "support_level";
    success: boolean;
    httpStatus: number | null;
    errorMessage: string | null;
  }): Promise<void> {
    const { error } = await this.admin.from("qomon_sync_log").insert({
      contact_interaction_id: input.contactInteractionId,
      target: input.target,
      success: input.success,
      http_status: input.httpStatus,
      error_message: input.errorMessage,
    });
    if (error) throw error;
  }

  async getQomonContactId(contactId: string): Promise<number | null> {
    const { data, error } = await this.admin
      .from("contacts")
      .select("qomon_id")
      .eq("id", contactId)
      .maybeSingle();
    if (error) throw error;
    return data ? (data.qomon_id as number) : null;
  }

  async getSupportLevelOptionId(label: string): Promise<number | null> {
    const { data, error } = await this.admin
      .from("qomon_support_levels")
      .select("qomon_option_id")
      .eq("label", label)
      .maybeSingle();
    if (error) throw error;
    return data ? (data.qomon_option_id as number) : null;
  }

  async listUnsyncedInteractions(): Promise<UnsyncedInteraction[]> {
    const { data, error } = await this.admin.from("contact_interactions").select("*");
    if (error) throw error;

    const { data: logRows, error: logError } = await this.admin
      .from("qomon_sync_log")
      .select("contact_interaction_id, target")
      .eq("success", true);
    if (logError) throw logError;

    const succeeded = new Set(
      (logRows || []).map((row) => `${row.contact_interaction_id}:${row.target}`),
    );

    return ((data || []) as InteractionRow[])
      .map((row) => {
        const interaction = toInteraction(row);
        const needsInteractionSync = !succeeded.has(`${interaction.id}:interaction`);
        const needsSupportLevelSync =
          interaction.supportLevel !== null && !succeeded.has(`${interaction.id}:support_level`);
        return { interaction, needsInteractionSync, needsSupportLevelSync };
      })
      .filter((entry) => entry.needsInteractionSync || entry.needsSupportLevelSync);
  }

  async refreshSupportLevels(levels: QomonSupportLevelOption[]): Promise<void> {
    const seenIds = levels.map((level) => level.id);
    for (const level of levels) {
      const { error } = await this.admin.from("qomon_support_levels").upsert(
        {
          qomon_option_id: level.id,
          label: level.label,
          is_active: true,
          synced_at: new Date().toISOString(),
        },
        { onConflict: "qomon_option_id" },
      );
      if (error) throw error;
    }
    if (seenIds.length > 0) {
      const { error } = await this.admin
        .from("qomon_support_levels")
        .update({ is_active: false })
        .not("qomon_option_id", "in", `(${seenIds.join(",")})`);
      if (error) throw error;
    }
  }
}
