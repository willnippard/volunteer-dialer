import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { Volunteer, VolunteerSuggestion } from "@/lib/volunteers/domain";
import type { VolunteerSummary, VolunteerSummaryRepository } from "@/lib/volunteers/admin";
import type { VolunteerRepository } from "@/lib/volunteers/service";

interface VolunteerRow {
  id: string;
  org_id: string;
  display_name: string;
  name_key: string;
  merged_into_id: string | null;
  last_seen_at: string | null;
  created_at: string;
}

const VOLUNTEER_COLUMNS = "id, org_id, display_name, name_key, merged_into_id, last_seen_at, created_at";

function toVolunteer(row: VolunteerRow): Volunteer {
  return {
    id: row.id,
    orgId: row.org_id,
    displayName: row.display_name,
    nameKey: row.name_key,
    mergedIntoId: row.merged_into_id,
    lastSeenAt: row.last_seen_at,
    createdAt: row.created_at,
  };
}

// Postgres unique_violation.
const UNIQUE_VIOLATION = "23505";

export class SupabaseVolunteerRepository implements VolunteerRepository, VolunteerSummaryRepository {
  private readonly admin = createAdminSupabaseClient();

  async findById(id: string): Promise<Volunteer | null> {
    const { data, error } = await this.admin.from("volunteers").select(VOLUNTEER_COLUMNS).eq("id", id).maybeSingle();
    if (error) throw error;
    return data ? toVolunteer(data as VolunteerRow) : null;
  }

  // Merges keep alias chains one hop long (see merge_volunteers), so a single
  // step reaches the volunteer that's still live.
  async resolve(id: string): Promise<Volunteer | null> {
    const volunteer = await this.findById(id);
    if (!volunteer?.mergedIntoId) return volunteer;
    return this.findById(volunteer.mergedIntoId);
  }

  async findByNameKey(orgId: string, key: string): Promise<Volunteer | null> {
    const { data, error } = await this.admin
      .from("volunteers")
      .select(VOLUNTEER_COLUMNS)
      .eq("org_id", orgId)
      .eq("name_key", key)
      .maybeSingle();
    if (error) throw error;
    return data ? toVolunteer(data as VolunteerRow) : null;
  }

  async create(orgId: string, displayName: string, nameKey: string): Promise<Volunteer> {
    const { data, error } = await this.admin
      .from("volunteers")
      .insert({ org_id: orgId, display_name: displayName, name_key: nameKey })
      .select(VOLUNTEER_COLUMNS)
      .single();
    if (error?.code === UNIQUE_VIOLATION) {
      // Two sign-ins with the same new name at once: the other one won.
      const existing = await this.findByNameKey(orgId, nameKey);
      if (existing) return existing;
    }
    if (error || !data) throw error || new Error("Volunteer insert returned no record");
    return toVolunteer(data as VolunteerRow);
  }

  async touch(id: string): Promise<void> {
    const { error } = await this.admin
      .from("volunteers")
      .update({ last_seen_at: new Date().toISOString() })
      .eq("id", id);
    if (error) throw error;
  }

  async suggest(
    orgId: string,
    campaignId: string,
    key: string,
    rosterOnly: boolean,
    limit: number,
  ): Promise<VolunteerSuggestion[]> {
    const { data, error } = await this.admin.rpc("suggest_volunteers", {
      p_org_id: orgId,
      p_campaign_id: campaignId,
      p_name_key: key,
      p_roster_only: rosterOnly,
      p_limit: limit,
    });
    if (error) throw error;
    return ((data || []) as Array<{ volunteer_id: string; display_name: string; on_roster: boolean }>).map(
      (row) => ({ volunteerId: row.volunteer_id, displayName: row.display_name, onRoster: row.on_roster }),
    );
  }

  async isOnRoster(campaignId: string, volunteerId: string): Promise<boolean> {
    const { data, error } = await this.admin
      .from("campaign_volunteers")
      .select("volunteer_id")
      .eq("campaign_id", campaignId)
      .eq("volunteer_id", volunteerId)
      .maybeSingle();
    if (error) throw error;
    return Boolean(data);
  }

  async addToRoster(campaignId: string, volunteerId: string, addedByStaffId: string | null): Promise<void> {
    const { error } = await this.admin
      .from("campaign_volunteers")
      .upsert(
        { campaign_id: campaignId, volunteer_id: volunteerId, added_by_staff_id: addedByStaffId },
        { onConflict: "campaign_id,volunteer_id", ignoreDuplicates: true },
      );
    if (error) throw error;
  }

  async removeFromRoster(campaignId: string, volunteerId: string): Promise<void> {
    const { error } = await this.admin
      .from("campaign_volunteers")
      .delete()
      .eq("campaign_id", campaignId)
      .eq("volunteer_id", volunteerId);
    if (error) throw error;
  }

  async listRoster(campaignId: string): Promise<Volunteer[]> {
    const { data, error } = await this.admin
      .from("campaign_volunteers")
      .select(`volunteer:volunteers!inner(${VOLUNTEER_COLUMNS})`)
      .eq("campaign_id", campaignId);
    if (error) throw error;
    return ((data || []) as unknown as Array<{ volunteer: VolunteerRow }>)
      .map((row) => toVolunteer(row.volunteer))
      .filter((volunteer) => !volunteer.mergedIntoId)
      .sort((a, b) => a.displayName.localeCompare(b.displayName));
  }

  async listByOrg(orgId: string): Promise<Volunteer[]> {
    const { data, error } = await this.admin
      .from("volunteers")
      .select(VOLUNTEER_COLUMNS)
      .eq("org_id", orgId)
      .is("merged_into_id", null)
      .order("display_name");
    if (error) throw error;
    return ((data || []) as VolunteerRow[]).map(toVolunteer);
  }

  async merge(orgId: string, sourceId: string, targetId: string): Promise<void> {
    const { error } = await this.admin.rpc("merge_volunteers", {
      p_org_id: orgId,
      p_source_id: sourceId,
      p_target_id: targetId,
    });
    if (error) throw error;
  }

  async listSummaries(orgId: string): Promise<VolunteerSummary[]> {
    const { data, error } = await this.admin.rpc("volunteer_summaries", { p_org_id: orgId });
    if (error) throw error;
    return (
      (data || []) as Array<{
        volunteer_id: string;
        display_name: string;
        last_seen_at: string | null;
        campaign_names: string[];
        interaction_count: number | string;
        aliases: string[];
      }>
    ).map((row) => ({
      volunteerId: row.volunteer_id,
      displayName: row.display_name,
      lastSeenAt: row.last_seen_at,
      campaignNames: row.campaign_names,
      // bigint may arrive as a string.
      interactionCount: Number(row.interaction_count),
      aliases: row.aliases,
    }));
  }
}
