import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";
import type {
  QomonClient,
  QomonSupportLevelOption,
  QomonSupportLevelTarget,
} from "@/lib/qomon/client";
import type { QomonSyncLogWriter, TagCache } from "@/lib/qomon/sync";

// Exported (rather than kept module-private) so selectUnsyncedInteractions
// below can be unit tested with hand-built rows, without going through the
// Supabase query builder.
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

export interface SyncLogRow {
  contact_interaction_id: string;
  target: string;
  success: boolean;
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

// Bounds how many interactions listUnsyncedInteractions() actually returns
// (the retry batch handed to the caller — one Qomon sync attempt per
// returned target) per invocation. This is applied to the *filtered*
// still-needs-syncing list, AFTER the sync-status check below — not to the
// raw contact_interactions query — so it can never cause already-resolved
// rows to crowd out genuinely unsynced ones. See CANDIDATE_POOL_LIMIT for
// the bound on the raw query. 500 comfortably covers a volunteer
// call-center's realistic daily interaction volume for a single cron run.
export const UNSYNCED_INTERACTIONS_LIMIT = 500;

// Bounds the pool of oldest contact_interactions rows fetched from the
// database and considered by the still-needs-syncing filter, BEFORE
// UNSYNCED_INTERACTIONS_LIMIT is applied to the filtered results. This pool
// must be scanned in full so that once its oldest rows are resolved (synced
// successfully or attempt-capped), still-unsynced newer rows within the pool
// remain reachable — otherwise a permanently-occupied window of old
// resolved rows starves out newer unsynced ones forever (the regression
// this two-tier bound fixes; see the fix report for details).
//
// Kept at 1000 — PostgREST's conventional default max-rows setting —
// rather than a larger figure: a `.limit()` above whatever the deployed
// project's actual db.max_rows is configured to would be silently cut down
// to that ceiling anyway (same truncation risk this file's original fix
// already flagged), so asking for more than the assumed-safe default risks
// quietly getting less than requested without any error. If a deployed
// project has explicitly raised db.max_rows, this can safely be raised to
// match.
const CANDIDATE_POOL_LIMIT = 1000;

// How many interaction ids go into each qomon_sync_log lookup. See
// listUnsyncedInteractions for why the lookup is batched at all.
const SYNC_LOG_LOOKUP_BATCH_SIZE = 200;

// Caps how many times a single interaction+target is retried. Without this,
// a permanently-failing sync (e.g. a bad Qomon contact id) would be
// re-attempted on every single cron invocation forever. Once a target has
// this many failed qomon_sync_log rows and no successful one, it's treated
// as not retryable — the failures remain visible in qomon_sync_log for
// someone to investigate, but the cron stops hammering Qomon for it.
const MAX_SYNC_ATTEMPTS_PER_TARGET = 5;

// Pure, DB-free core of listUnsyncedInteractions(): given a pool of
// candidate contact_interactions rows (oldest-first — see
// CANDIDATE_POOL_LIMIT above for how that pool is fetched) and the
// qomon_sync_log rows scoped to that pool, determines which interactions
// still need syncing and returns at most UNSYNCED_INTERACTIONS_LIMIT of
// them.
//
// Pulled out as its own exported function (rather than inlined in the
// Supabase-calling method) specifically so the fix's key property — the
// still-needs-syncing filter runs over the full candidate pool BEFORE the
// UNSYNCED_INTERACTIONS_LIMIT slice, not the other way around — can be unit
// tested directly, without mocking the Supabase query builder. See
// src/test/qomon-sync-repository.test.ts.
export function selectUnsyncedInteractions(
  candidateRows: InteractionRow[],
  logRows: SyncLogRow[],
): UnsyncedInteraction[] {
  const succeeded = new Set<string>();
  const failedAttempts = new Map<string, number>();
  for (const row of logRows) {
    const key = `${row.contact_interaction_id}:${row.target}`;
    if (row.success) {
      succeeded.add(key);
    } else {
      failedAttempts.set(key, (failedAttempts.get(key) || 0) + 1);
    }
  }

  const isRetryable = (key: string) =>
    !succeeded.has(key) && (failedAttempts.get(key) || 0) < MAX_SYNC_ATTEMPTS_PER_TARGET;

  // Filter for "still needs syncing" over every candidate row first, and
  // only THEN slice to UNSYNCED_INTERACTIONS_LIMIT. contact_interactions is
  // append-only, so filtering after limiting (the pre-fix behavior) would
  // always select the same oldest rows regardless of sync status — once
  // those rows outnumbered the limit, genuinely-unsynced newer rows could
  // never be reached. Filtering first means a resolved row is simply
  // dropped instead of occupying a slot, so newer unsynced rows within the
  // pool surface as soon as older ones are resolved.
  const unsynced = candidateRows
    .map((row) => {
      const interaction = toInteraction(row);
      const needsInteractionSync = isRetryable(`${interaction.id}:interaction`);
      const needsSupportLevelSync =
        interaction.supportLevel !== null && isRetryable(`${interaction.id}:support_level`);
      return { interaction, needsInteractionSync, needsSupportLevelSync };
    })
    .filter((entry) => entry.needsInteractionSync || entry.needsSupportLevelSync);

  return unsynced.slice(0, UNSYNCED_INTERACTIONS_LIMIT);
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

  // Demo campaigns opt out of Qomon so practice calls never reach the real
  // CRM. Both Qomon write paths -- the interactions route's after() block and
  // the retry cron -- go through this class, so the decision lives here rather
  // than being repeated (and eventually forgotten) in each caller.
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

  private async nonSyncingCampaignIds(): Promise<string[]> {
    const { data, error } = await this.admin
      .from("campaigns")
      .select("id")
      .eq("sync_to_qomon", false);
    if (error) throw error;
    return ((data || []) as Array<{ id: string }>).map((row) => row.id);
  }

  async getSupportLevelTarget(label: string): Promise<QomonSupportLevelTarget | null> {
    const { data, error } = await this.admin
      .from("qomon_support_levels")
      .select("qomon_form_id, qomon_value")
      .eq("label", label)
      .maybeSingle();
    if (error) throw error;
    const row = data as { qomon_form_id: number | null; qomon_value: string | null } | null;
    if (!row || row.qomon_form_id === null || row.qomon_value === null) return null;
    return { formId: row.qomon_form_id, value: row.qomon_value };
  }

  async listUnsyncedInteractions(): Promise<UnsyncedInteraction[]> {
    // Interactions from campaigns that do not sync are excluded from the pool
    // entirely rather than skipped later. Skipping them would leave them
    // unsynced forever without ever reaching MAX_SYNC_ATTEMPTS_PER_TARGET
    // (nothing is attempted, so nothing is logged), and contact_interactions
    // is append-only with an oldest-first pool -- so they would accumulate
    // permanently at the front of it and eventually crowd out real
    // interactions still waiting to sync.
    const skipCampaignIds = await this.nonSyncingCampaignIds();

    // Oldest-first candidate pool, bounded by CANDIDATE_POOL_LIMIT (not
    // UNSYNCED_INTERACTIONS_LIMIT — see that constant's comment for why the
    // two are deliberately different sizes and applied at different
    // stages).
    //
    // The filter has to be applied before .order()/.limit(): those return a
    // transform builder that no longer exposes .not(). contact_interactions
    // .campaign_id is NOT NULL (see 20260823000100_require_campaign_id), so
    // `not.in` cannot silently drop rows the way it would on a nullable
    // column.
    const pool = this.admin.from("contact_interactions").select("*");
    const { data, error } = await (skipCampaignIds.length > 0
      ? pool.not("campaign_id", "in", `(${skipCampaignIds.map((id) => `"${id}"`).join(",")})`)
      : pool
    )
      .order("created_at", { ascending: true })
      .limit(CANDIDATE_POOL_LIMIT);
    if (error) throw error;

    const candidateRows = (data || []) as InteractionRow[];
    const candidateIds = candidateRows.map((row) => row.id);
    if (candidateIds.length === 0) return [];

    // Scoped to just this pool's interaction ids (rather than a full,
    // ever-growing scan of qomon_sync_log) so this stays bounded too, and
    // includes failed rows so we can enforce MAX_SYNC_ATTEMPTS_PER_TARGET.
    //
    // Batched because PostgREST carries the `in` list in the URL: a full
    // pool's worth of uuids is ~38KB, which gets the request rejected and
    // fails the whole run. Each batch is ~7KB.
    const logRows: SyncLogRow[] = [];
    for (let i = 0; i < candidateIds.length; i += SYNC_LOG_LOOKUP_BATCH_SIZE) {
      const { data, error: logError } = await this.admin
        .from("qomon_sync_log")
        .select("contact_interaction_id, target, success")
        .in("contact_interaction_id", candidateIds.slice(i, i + SYNC_LOG_LOOKUP_BATCH_SIZE));
      if (logError) throw logError;
      logRows.push(...((data || []) as SyncLogRow[]));
    }

    return selectUnsyncedInteractions(candidateRows, logRows);
  }

  async refreshSupportLevels(levels: QomonSupportLevelOption[]): Promise<void> {
    const seenIds = levels.map((level) => level.id);
    for (const level of levels) {
      const { error } = await this.admin.from("qomon_support_levels").upsert(
        {
          qomon_option_id: level.id,
          qomon_form_id: level.formId,
          qomon_value: level.value,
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
