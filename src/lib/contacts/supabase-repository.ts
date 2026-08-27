import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { Contact, ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";
import type { ContactRepository, SupportLevelOption } from "@/lib/contacts/service";

interface ContactRow {
  id: string;
  qomon_id: number;
  first_name: string;
  last_name: string;
  phone_e164: string;
  total_donations: number;
  member_status: string | null;
  preferred_language: string | null;
  city: string | null;
  riding: string | null;
  province: string | null;
  tags: string[];
  contacted: boolean;
  contacted_at: string | null;
  claimed_by: string | null;
  claimed_at: string | null;
}

interface InteractionRow {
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

interface SupportLevelRow {
  label: string;
  qomon_option_id: number;
}

function toContact(row: ContactRow): Contact {
  return {
    id: row.id,
    qomonId: row.qomon_id,
    firstName: row.first_name,
    lastName: row.last_name,
    phoneE164: row.phone_e164,
    totalDonations: row.total_donations,
    memberStatus: row.member_status,
    preferredLanguage: row.preferred_language,
    city: row.city,
    riding: row.riding,
    province: row.province,
    tags: row.tags,
    contacted: row.contacted,
    contactedAt: row.contacted_at,
    claimedBy: row.claimed_by,
    claimedAt: row.claimed_at,
  };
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

function firstRow<T>(value: unknown): T | null {
  if (Array.isArray(value)) return (value[0] as T | undefined) || null;
  return (value as T | null) || null;
}

export class SupabaseContactRepository implements ContactRepository {
  private readonly admin = createAdminSupabaseClient();

  async claimNext(volunteerName: string, campaignId: string): Promise<Contact | null> {
    const { data, error } = await this.admin.rpc("claim_next_contact", {
      p_campaign_id: campaignId,
      p_volunteer_name: volunteerName,
    });
    if (error) throw error;
    const row = firstRow<ContactRow>(data);
    // claim_next_contact is declared `returns public.contacts` (a composite type). When the
    // contact pool is exhausted, plpgsql returns a NULL composite; PostgREST executes
    // composite-returning RPCs as `SELECT * FROM fn(...)`, which for a NULL composite can
    // materialize as one row of all-NULL columns rather than zero rows. That row is truthy, so
    // firstRow()'s `|| null` check alone would not catch it and toContact() would build a
    // Contact with every field null. Guard explicitly on a real id so the empty-queue case
    // always returns null here, regardless of which shape PostgREST chose to send.
    return row && row.id ? toContact(row) : null;
  }

  async countByCampaign(campaignId: string): Promise<{ total: number; contacted: number }> {
    const { count: total, error: totalError } = await this.admin
      .from("contacts")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId);
    if (totalError) throw totalError;

    const { count: contacted, error: contactedError } = await this.admin
      .from("contacts")
      .select("id", { count: "exact", head: true })
      .eq("campaign_id", campaignId)
      .eq("contacted", true);
    if (contactedError) throw contactedError;

    return { total: total ?? 0, contacted: contacted ?? 0 };
  }

  async getCampaignId(contactId: string): Promise<string | null> {
    const { data, error } = await this.admin
      .from("contacts")
      .select("campaign_id")
      .eq("id", contactId)
      .maybeSingle();
    if (error) throw error;
    return data?.campaign_id ?? null;
  }

  async insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: ContactOutcome;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
    updateNeeded: boolean;
    updateNeededNotes: string | null;
    callbackRequested: boolean;
    callbackDays: string[];
    callbackTimes: string[];
    dataTeamNotes: string | null;
  }): Promise<ContactInteraction> {
    const { data, error } = await this.admin
      .from("contact_interactions")
      .insert({
        contact_id: input.contactId,
        call_id: input.callId,
        volunteer_name: input.volunteerName,
        outcome: input.outcome,
        notes: input.notes,
        support_level: input.supportLevel,
        update_needed: input.updateNeeded,
        update_needed_notes: input.updateNeededNotes,
        callback_requested: input.callbackRequested,
        callback_days: input.callbackDays,
        callback_times: input.callbackTimes,
        data_team_notes: input.dataTeamNotes,
      })
      .select("*")
      .single();
    if (error || !data) throw error || new Error("Interaction insert returned no record");
    return toInteraction(data as InteractionRow);
  }

  async releaseContact(contactId: string, volunteerName: string): Promise<void> {
    // Guard the release with the exact claim (id + claimed_by + still
    // contacted) directly in the WHERE clause so this is one atomic,
    // race-free statement -- not a read-then-write that could release a
    // contact someone else has since claimed via a re-import/edge case.
    const { data, error } = await this.admin
      .from("contacts")
      .update({ contacted: false, contacted_at: null, claimed_by: null, claimed_at: null })
      .eq("id", contactId)
      .eq("claimed_by", volunteerName)
      .eq("contacted", true)
      .select("id");
    if (error) throw error;
    if (!data || data.length === 0) {
      throw new Error("This contact isn't currently claimed by you, so it can't be skipped.");
    }
  }

  async listActiveSupportLevels(): Promise<SupportLevelOption[]> {
    const { data, error } = await this.admin
      .from("qomon_support_levels")
      .select("label, qomon_option_id")
      .eq("is_active", true)
      .order("label");
    if (error) throw error;
    return ((data || []) as SupportLevelRow[]).map((row) => ({
      label: row.label,
      qomonOptionId: row.qomon_option_id,
    }));
  }
}

export function publicContact(contact: Contact) {
  return {
    id: contact.id,
    firstName: contact.firstName,
    lastName: contact.lastName,
    memberStatus: contact.memberStatus,
    preferredLanguage: contact.preferredLanguage,
    city: contact.city,
    riding: contact.riding,
    province: contact.province,
    tags: contact.tags,
  };
}
