import type { CampaignVoicemailRepository } from "@/phonebank/lib/campaigns/voicemail-service";
import { newVoicemailObjectPath } from "@/phonebank/lib/campaigns/voicemail";
import type {
  CampaignVoicemail,
  VoicemailMatchField,
  VoicemailMatchOperator,
} from "@/phonebank/lib/campaigns/voicemail-rules";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

interface VoicemailRow {
  id: string;
  campaign_id: string;
  label: string;
  object_path: string;
  position: number;
  match_field: VoicemailMatchField | null;
  match_operator: VoicemailMatchOperator | null;
  match_values: string[] | null;
}

const VOICEMAIL_COLUMNS =
  "id, campaign_id, label, object_path, position, match_field, match_operator, match_values";

function toVoicemail(row: VoicemailRow): CampaignVoicemail {
  return {
    id: row.id,
    campaignId: row.campaign_id,
    label: row.label,
    objectPath: row.object_path,
    position: row.position,
    matchField: row.match_field,
    matchOperator: row.match_operator,
    matchValues: row.match_values,
  };
}

export class SupabaseCampaignVoicemailRepository implements CampaignVoicemailRepository {
  private readonly admin = createAdminSupabaseClient();

  async listByCampaign(campaignId: string): Promise<CampaignVoicemail[]> {
    const { data, error } = await this.admin
      .from("campaign_voicemails")
      .select(VOICEMAIL_COLUMNS)
      .eq("campaign_id", campaignId)
      .order("position");
    if (error) throw error;
    return ((data || []) as VoicemailRow[]).map(toVoicemail);
  }

  async findById(id: string): Promise<CampaignVoicemail | null> {
    const { data, error } = await this.admin
      .from("campaign_voicemails")
      .select(VOICEMAIL_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? toVoicemail(data as VoicemailRow) : null;
  }

  async create(input: Omit<CampaignVoicemail, "id">): Promise<CampaignVoicemail> {
    // The id is generated here rather than by the database default, because
    // object_path has to embed it and we want both written in one insert.
    const id = crypto.randomUUID();
    const { data, error } = await this.admin
      .from("campaign_voicemails")
      .insert({
        id,
        campaign_id: input.campaignId,
        label: input.label,
        object_path: input.objectPath || newVoicemailObjectPath(input.campaignId, id),
        position: input.position,
        match_field: input.matchField,
        match_operator: input.matchOperator,
        match_values: input.matchValues,
      })
      .select(VOICEMAIL_COLUMNS)
      .single();
    if (error || !data) throw error || new Error("Voicemail insert returned no record");
    return toVoicemail(data as VoicemailRow);
  }

  async updateCondition(
    id: string,
    condition: {
      matchField: VoicemailMatchField | null;
      matchOperator: VoicemailMatchOperator | null;
      matchValues: string[] | null;
    },
  ): Promise<void> {
    const { error } = await this.admin
      .from("campaign_voicemails")
      .update({
        match_field: condition.matchField,
        match_operator: condition.matchOperator,
        match_values: condition.matchValues,
      })
      .eq("id", id);
    if (error) throw error;
  }

  async updateLabel(id: string, label: string): Promise<void> {
    const { error } = await this.admin.from("campaign_voicemails").update({ label }).eq("id", id);
    if (error) throw error;
  }

  async remove(id: string): Promise<void> {
    const { error } = await this.admin.from("campaign_voicemails").delete().eq("id", id);
    if (error) throw error;
  }

  async move(id: string, direction: "up" | "down"): Promise<void> {
    const { error } = await this.admin.rpc("move_campaign_voicemail", {
      p_id: id,
      p_direction: direction,
    });
    if (error) throw error;
  }

  async nextPosition(campaignId: string): Promise<number> {
    const { data, error } = await this.admin
      .from("campaign_voicemails")
      .select("position")
      .eq("campaign_id", campaignId)
      .order("position", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    const row = data as { position: number } | null;
    return row ? row.position + 1 : 0;
  }

  async listFieldValues(campaignId: string, field: VoicemailMatchField): Promise<string[]> {
    const { data, error } = await this.admin.rpc("campaign_contact_field_values", {
      p_campaign_id: campaignId,
      p_field: field,
    });
    if (error) throw error;
    return (data || []) as string[];
  }
}
