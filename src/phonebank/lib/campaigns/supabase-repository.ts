import type { Campaign } from "@/phonebank/lib/campaigns/domain";
import type { CampaignRepository } from "@/phonebank/lib/campaigns/service";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

interface CampaignRow {
  id: string;
  org_id: string;
  name: string;
  slug: string;
  call_script: string;
  is_active: boolean;
  prioritize_donors: boolean;
  deprioritize_members: boolean;
  repeat_contacts: boolean;
  sync_to_qomon: boolean;
  callbacks_enabled: boolean;
  require_roster: boolean;
  simulate_calls: boolean;
  created_at: string;
  updated_at: string;
}

const CAMPAIGN_COLUMNS =
  "id, org_id, name, slug, call_script, is_active, prioritize_donors, deprioritize_members, repeat_contacts, sync_to_qomon, callbacks_enabled, require_roster, simulate_calls, created_at, updated_at";

function toCampaign(row: CampaignRow): Campaign {
  return {
    id: row.id,
    orgId: row.org_id,
    name: row.name,
    slug: row.slug,
    callScript: row.call_script,
    isActive: row.is_active,
    prioritizeDonors: row.prioritize_donors,
    deprioritizeMembers: row.deprioritize_members,
    repeatContacts: row.repeat_contacts,
    syncToQomon: row.sync_to_qomon,
    callbacksEnabled: row.callbacks_enabled,
    requireRoster: row.require_roster,
    simulateCalls: row.simulate_calls,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SupabaseCampaignRepository implements CampaignRepository {
  private readonly admin = createAdminSupabaseClient();

  async create(input: {
    orgId: string;
    name: string;
    slug: string;
    passwordHash: string;
    repeatContacts: boolean;
    syncToQomon: boolean;
    callbacksEnabled: boolean;
  }): Promise<Campaign> {
    const { data, error } = await this.admin
      .from("campaigns")
      .insert({
        org_id: input.orgId,
        name: input.name,
        slug: input.slug,
        volunteer_password_hash: input.passwordHash,
        repeat_contacts: input.repeatContacts,
        sync_to_qomon: input.syncToQomon,
        callbacks_enabled: input.callbacksEnabled,
      })
      .select(CAMPAIGN_COLUMNS)
      .single();
    if (error || !data) throw error || new Error("Campaign insert returned no record");
    return toCampaign(data as CampaignRow);
  }

  async findById(id: string): Promise<Campaign | null> {
    const { data, error } = await this.admin
      .from("campaigns")
      .select(CAMPAIGN_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? toCampaign(data as CampaignRow) : null;
  }

  async findBySlug(slug: string): Promise<Campaign | null> {
    const { data, error } = await this.admin
      .from("campaigns")
      .select(CAMPAIGN_COLUMNS)
      .eq("slug", slug)
      .maybeSingle();
    if (error) throw error;
    return data ? toCampaign(data as CampaignRow) : null;
  }

  async listByOrg(orgId: string): Promise<Campaign[]> {
    const { data, error } = await this.admin
      .from("campaigns")
      .select(CAMPAIGN_COLUMNS)
      .eq("org_id", orgId)
      .order("name");
    if (error) throw error;
    return ((data || []) as CampaignRow[]).map(toCampaign);
  }

  async updateName(campaignId: string, name: string): Promise<void> {
    const { error } = await this.admin.from("campaigns").update({ name }).eq("id", campaignId);
    if (error) throw error;
  }

  async updateCallScript(campaignId: string, callScript: string): Promise<void> {
    const { error } = await this.admin
      .from("campaigns")
      .update({ call_script: callScript })
      .eq("id", campaignId);
    if (error) throw error;
  }

  async updatePrioritizeDonors(campaignId: string, prioritizeDonors: boolean): Promise<void> {
    const { error } = await this.admin
      .from("campaigns")
      .update({ prioritize_donors: prioritizeDonors })
      .eq("id", campaignId);
    if (error) throw error;
  }

  async updateDeprioritizeMembers(campaignId: string, deprioritizeMembers: boolean): Promise<void> {
    const { error } = await this.admin
      .from("campaigns")
      .update({ deprioritize_members: deprioritizeMembers })
      .eq("id", campaignId);
    if (error) throw error;
  }

  async updateCallbacksEnabled(campaignId: string, callbacksEnabled: boolean): Promise<void> {
    const { error } = await this.admin
      .from("campaigns")
      .update({ callbacks_enabled: callbacksEnabled })
      .eq("id", campaignId);
    if (error) throw error;
  }

  async updateActive(campaignId: string, isActive: boolean): Promise<void> {
    const { error } = await this.admin.from("campaigns").update({ is_active: isActive }).eq("id", campaignId);
    if (error) throw error;
  }

  async updateRequireRoster(campaignId: string, requireRoster: boolean): Promise<void> {
    const { error } = await this.admin
      .from("campaigns")
      .update({ require_roster: requireRoster })
      .eq("id", campaignId);
    if (error) throw error;
  }

  async updatePasswordHash(campaignId: string, passwordHash: string): Promise<void> {
    const { error } = await this.admin
      .from("campaigns")
      .update({ volunteer_password_hash: passwordHash })
      .eq("id", campaignId);
    if (error) throw error;
  }

  async listActivePasswordHashes(): Promise<Array<{ campaignId: string; passwordHash: string }>> {
    const { data, error } = await this.admin
      .from("campaigns")
      .select("id, volunteer_password_hash")
      .eq("is_active", true)
      .order("id");
    if (error) throw error;
    return ((data || []) as Array<{ id: string; volunteer_password_hash: string }>).map((row) => ({
      campaignId: row.id,
      passwordHash: row.volunteer_password_hash,
    }));
  }
}
