import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";
import type {
  QomonClient,
  QomonSupportLevelOption,
  QomonSupportLevelTarget,
} from "@/lib/qomon/client";
import type { QomonSyncLogWriter, TagCache } from "@/lib/qomon/sync";

// Exported (rather than kept module-private) so toUnsyncedInteractions below
// can be unit tested with hand-built rows, without going through the Supabase
// query builder.
export interface InteractionRow {
  id: string;
  contact_id: string;
  call_id: string | null;
  volunteer_name: string;
  outcome: ContactOutcome;
  notes: string | null;
  support_level: string | null;
  update_needed: boolean;
  update_needed_notes: string | null;
  callback_requested: boolean;
  callback_days: string[];
  callback_times: string[];
  data_team_notes: string | null;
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
    updateNeeded: row.update_needed,
    updateNeededNotes: row.update_needed_notes,
    callbackRequested: row.callback_requested,
    callbackDays: row.callback_days as ContactInteraction["callbackDays"],
    callbackTimes: row.callback_times as ContactInteraction["callbackTimes"],
    dataTeamNotes: row.data_team_notes,
    createdAt: row.created_at,
  };
}

export interface UnsyncedInteraction {
  interaction: ContactInteraction;
  needsInteractionSync: boolean;
  needsSupportLevelSync: boolean;
}

// How many interactions one retry run attempts, oldest first. Anything past
// this is picked up by the next run.
export const UNSYNCED_INTERACTIONS_LIMIT = 500;

// How many interaction ids go into each contact_interactions lookup.
// PostgREST carries the `in` list in the URL: 500 uuids is ~19KB, which risks
// the request being rejected, while 200 is ~7KB.
const ID_LOOKUP_BATCH_SIZE = 200;

// Caps how many times a single interaction+target is retried. Without this,
// a permanently-failing sync (e.g. a contact deleted in Qomon) would be
// re-attempted on every run forever. Once a target has this many failed
// qomon_sync_log rows and no successful one, it's no longer returned -- the
// failures remain visible in qomon_sync_log for someone to investigate.
const MAX_SYNC_ATTEMPTS_PER_TARGET = 5;

// One row from the qomon_unsynced_interactions function.
export interface UnsyncedTargetsRow {
  contact_interaction_id: string;
  needs_interaction: boolean;
  needs_support_level: boolean;
}

// Pairs each qomon_unsynced_interactions row with its interaction, keeping the
// function's oldest-first order. An interaction missing from `rows` (gone
// between the two queries) is dropped rather than failing the run.
export function toUnsyncedInteractions(
  targets: UnsyncedTargetsRow[],
  rows: InteractionRow[],
): UnsyncedInteraction[] {
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  return targets.flatMap((target) => {
    const row = rowsById.get(target.contact_interaction_id);
    if (!row) return [];
    return [
      {
        interaction: toInteraction(row),
        needsInteractionSync: target.needs_interaction,
        needsSupportLevelSync: target.needs_support_level,
      },
    ];
  });
}

// Scoped to one organization: its Qomon account has its own tags and support
// levels, so the caches here are per organization too.
export class SupabaseQomonSyncRepository implements TagCache, QomonSyncLogWriter {
  private readonly admin = createAdminSupabaseClient();

  constructor(
    private readonly qomonClient: QomonClient,
    private readonly orgId: string,
  ) {}

  async getTagId(label: string): Promise<number> {
    const { data, error } = await this.admin
      .from("qomon_interaction_tags")
      .select("qomon_tag_id")
      .eq("org_id", this.orgId)
      .eq("label", label)
      .maybeSingle();
    if (error) throw error;
    if (data) return data.qomon_tag_id as number;

    const created = await this.qomonClient.findOrCreateTag(label);
    const { error: upsertError } = await this.admin
      .from("qomon_interaction_tags")
      .upsert({ org_id: this.orgId, label, qomon_tag_id: created.id }, { onConflict: "org_id,label" });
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

  // Demo campaigns opt out of Qomon so practice calls never reach the real
  // CRM. This is the check for the interactions route's after() block; the
  // retry run gets the same rule from qomon_unsynced_interactions, which only
  // returns interactions from campaigns with sync_to_qomon on.
  //
  // Phrased positively, and defaulting to "yes, sync": a campaign that has
  // gone missing, or a column that stops resolving, must not silently turn
  // into "don't bother telling Qomon" for a real campaign. Losing CRM writes
  // quietly is far worse than a failed sync someone can see in the log.
  //
  // Two queries rather than one embedded select: an embedded
  // `campaign:campaigns(sync_to_qomon)` depends on PostgREST resolving the
  // foreign key by name, and this runs in a background task where a silent
  // shape change would be invisible.
  async campaignSyncsToQomon(contactId: string): Promise<boolean> {
    const { data: contact, error } = await this.admin
      .from("contacts")
      .select("campaign_id")
      .eq("id", contactId)
      .maybeSingle();
    if (error) throw error;
    // A contact deleted mid-sync still counts as syncing, so the caller falls
    // through to its existing "no qomon contact id" path and logs something,
    // rather than this silently swallowing a real interaction.
    if (!contact) return true;

    const { data: campaign, error: campaignError } = await this.admin
      .from("campaigns")
      .select("sync_to_qomon")
      .eq("id", (contact as { campaign_id: string }).campaign_id)
      .maybeSingle();
    if (campaignError) throw campaignError;
    // A missing campaign row, or a null column, reads as "sync" for the same
    // reason as above.
    return (campaign as { sync_to_qomon?: boolean } | null)?.sync_to_qomon !== false;
  }

  async getSupportLevelTarget(label: string): Promise<QomonSupportLevelTarget | null> {
    const { data, error } = await this.admin
      .from("qomon_support_levels")
      .select("qomon_form_id, qomon_value")
      .eq("org_id", this.orgId)
      .eq("label", label)
      .maybeSingle();
    if (error) throw error;
    const row = data as { qomon_form_id: number | null; qomon_value: string | null } | null;
    if (!row || row.qomon_form_id === null || row.qomon_value === null) return null;
    return { formId: row.qomon_form_id, value: row.qomon_value };
  }

  async listUnsyncedInteractions(): Promise<UnsyncedInteraction[]> {
    // The database works out what still needs syncing (see the
    // qomon_unsynced_interactions migration), across every interaction rather
    // than a fixed window of the oldest ones, and leaves out campaigns with
    // sync_to_qomon off. Reading a window here instead stranded every
    // interaction newer than the 1000th once a deployment passed 1000.
    const { data, error } = await this.admin.rpc("qomon_unsynced_interactions", {
      p_org_id: this.orgId,
      p_limit: UNSYNCED_INTERACTIONS_LIMIT,
      p_max_attempts: MAX_SYNC_ATTEMPTS_PER_TARGET,
    });
    if (error) throw error;
    const targets = (data || []) as UnsyncedTargetsRow[];

    const ids = targets.map((target) => target.contact_interaction_id);
    const rows: InteractionRow[] = [];
    for (let i = 0; i < ids.length; i += ID_LOOKUP_BATCH_SIZE) {
      const { data: batch, error: rowsError } = await this.admin
        .from("contact_interactions")
        .select("*")
        .in("id", ids.slice(i, i + ID_LOOKUP_BATCH_SIZE));
      if (rowsError) throw rowsError;
      rows.push(...((batch || []) as InteractionRow[]));
    }

    return toUnsyncedInteractions(targets, rows);
  }

  async refreshSupportLevels(levels: QomonSupportLevelOption[]): Promise<void> {
    const seenIds = levels.map((level) => level.id);
    for (const level of levels) {
      const { error } = await this.admin.from("qomon_support_levels").upsert(
        {
          org_id: this.orgId,
          qomon_option_id: level.id,
          qomon_form_id: level.formId,
          qomon_value: level.value,
          label: level.label,
          is_active: true,
          synced_at: new Date().toISOString(),
        },
        { onConflict: "org_id,qomon_option_id" },
      );
      if (error) throw error;
    }
    if (seenIds.length > 0) {
      const { error } = await this.admin
        .from("qomon_support_levels")
        .update({ is_active: false })
        .eq("org_id", this.orgId)
        .not("qomon_option_id", "in", `(${seenIds.join(",")})`);
      if (error) throw error;
    }
  }
}
