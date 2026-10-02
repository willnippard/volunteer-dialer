import type { Campaign, CampaignOwner } from "@/lib/campaigns/domain";
import type { CampaignRepository } from "@/lib/campaigns/service";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

interface CampaignRow {
  id: string;
  name: string;
  slug: string;
  call_script: string;
  is_active: boolean;
  prioritize_donors: boolean;
  deprioritize_members: boolean;
  repeat_contacts: boolean;
  sync_to_qomon: boolean;
  callbacks_enabled: boolean;
  created_at: string;
  updated_at: string;
}

const CAMPAIGN_COLUMNS =
  "id, name, slug, call_script, is_active, prioritize_donors, deprioritize_members, repeat_contacts, sync_to_qomon, callbacks_enabled, created_at, updated_at";

function toCampaign(row: CampaignRow): Campaign {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    callScript: row.call_script,
    isActive: row.is_active,
    prioritizeDonors: row.prioritize_donors,
    deprioritizeMembers: row.deprioritize_members,
    repeatContacts: row.repeat_contacts,
    syncToQomon: row.sync_to_qomon,
    callbacksEnabled: row.callbacks_enabled,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class SupabaseCampaignRepository implements CampaignRepository {
  private readonly admin = createAdminSupabaseClient();

  async create(input: {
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

  async listAll(): Promise<Campaign[]> {
    const { data, error } = await this.admin.from("campaigns").select(CAMPAIGN_COLUMNS).order("name");
    if (error) throw error;
    return ((data || []) as CampaignRow[]).map(toCampaign);
  }

  async listForOwner(adminId: string): Promise<Campaign[]> {
    const { data, error } = await this.admin
      .from("campaign_owners")
      .select(`campaign:campaigns(${CAMPAIGN_COLUMNS})`)
      .eq("admin_id", adminId);
    if (error) throw error;
    return ((data || []) as unknown as Array<{ campaign: CampaignRow | null }>)
      .map((row) => row.campaign)
      .filter((row): row is CampaignRow => Boolean(row))
      .map(toCampaign)
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async listOwners(campaignId: string): Promise<CampaignOwner[]> {
    const { data, error } = await this.admin
      .from("campaign_owners")
      .select("admin_id, admin:admins(name)")
      .eq("campaign_id", campaignId);
    if (error) throw error;
    return ((data || []) as unknown as Array<{ admin_id: string; admin: { name: string } | null }>).map(
      (row) => ({ adminId: row.admin_id, name: row.admin?.name || "" }),
    );
  }

  async isOwner(campaignId: string, adminId: string): Promise<boolean> {
    const { data, error } = await this.admin
      .from("campaign_owners")
      .select("admin_id")
      .eq("campaign_id", campaignId)
      .eq("admin_id", adminId)
      .maybeSingle();
    if (error) throw error;
    return Boolean(data);
  }

  async addOwner(campaignId: string, adminId: string): Promise<void> {
    const { error } = await this.admin
      .from("campaign_owners")
      .upsert({ campaign_id: campaignId, admin_id: adminId }, { onConflict: "campaign_id,admin_id" });
    if (error) throw error;
  }

  async removeOwner(campaignId: string, adminId: string): Promise<void> {
    const { error } = await this.admin
      .from("campaign_owners")
      .delete()
      .eq("campaign_id", campaignId)
      .eq("admin_id", adminId);
    if (error) throw error;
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
