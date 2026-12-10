import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { Contact, ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";
import type { ContactRepository, SupportLevelOption, VolunteerRef } from "@/lib/contacts/service";
import { resolveTimezone } from "@/lib/contacts/timezone";
import type { VoicemailMatchContext } from "@/lib/campaigns/voicemail-rules";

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

interface CampaignContactStatsRow {
  total: number | string;
  called: number | string;
  claimed: number | string;
}

function firstRow<T>(value: unknown): T | null {
  if (Array.isArray(value)) return (value[0] as T | undefined) || null;
  return (value as T | null) || null;
}

export class SupabaseContactRepository implements ContactRepository {
  private readonly admin = createAdminSupabaseClient();

  async claimNext(volunteer: VolunteerRef): Promise<Contact | null> {
    // The organization-checked signature: it refuses a campaign or volunteer
    // from another organization, and records which volunteer claimed it.
    const { data, error } = await this.admin.rpc("claim_next_contact", {
      p_org_id: volunteer.orgId,
      p_campaign_id: volunteer.campaignId,
      p_volunteer_id: volunteer.volunteerId,
      p_volunteer_name: volunteer.volunteerName,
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

  async countByCampaign(
    campaignId: string,
  ): Promise<{ total: number; called: number; claimed: number }> {
    const { data, error } = await this.admin.rpc("campaign_contact_stats", {
      p_campaign_id: campaignId,
    });
    if (error) throw error;
    // The counts come back as Postgres bigint, which PostgREST may serialize
    // as a string rather than a number; Number() normalizes both shapes.
    const row = firstRow<CampaignContactStatsRow>(data);
    return {
      total: Number(row?.total ?? 0),
      called: Number(row?.called ?? 0),
      claimed: Number(row?.claimed ?? 0),
    };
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

  async campaignCallbacksEnabled(campaignId: string): Promise<boolean> {
    const { data, error } = await this.admin
      .from("campaigns")
      .select("callbacks_enabled")
      .eq("id", campaignId)
      .maybeSingle();
    if (error) throw error;
    // A campaign that has gone missing collects nothing. Unlike the Qomon
    // gate, the safe default here is "off": dropping a callback loses one
    // optional field, where keeping it would push a tag to the CRM for a
    // campaign that no longer exists.
    return (data as { callbacks_enabled?: boolean } | null)?.callbacks_enabled === true;
  }

  // Deliberately narrow: the three matchable fields plus the campaign for the
  // cross-campaign assertion. The phone number must not travel with this.
  async getVoicemailMatchContext(
    contactId: string,
  ): Promise<(VoicemailMatchContext & { campaignId: string }) | null> {
    const { data, error } = await this.admin
      .from("contacts")
      .select("campaign_id, member_status, preferred_language, tags")
      .eq("id", contactId)
      .maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const row = data as {
      campaign_id: string;
      member_status: string | null;
      preferred_language: string | null;
      tags: string[] | null;
    };
    return {
      campaignId: row.campaign_id,
      memberStatus: row.member_status,
      preferredLanguage: row.preferred_language,
      tags: row.tags || [],
    };
  }

  async insertInteraction(input: {
    contactId: string;
    volunteerId: string;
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
        volunteer_id: input.volunteerId,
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

  async releaseContact(contactId: string, volunteer: VolunteerRef): Promise<void> {
    // Guard the release with the exact claim (id + claimer + still held)
    // directly in the WHERE clause so this is one atomic, race-free statement
    // -- not a read-then-write that could release a contact someone else has
    // since claimed via a re-import/edge case.
    //
    // "Still held" is claimed_at, not contacted. A demo campaign's claim
    // deliberately leaves contacted false so the contact stays dialable (see
    // the is_demo branch of claim_next_contact), and a `contacted = true`
    // filter would match nothing there, breaking Skip in the one campaign
    // built to demonstrate it. Nothing is lost for a real campaign: release
    // nulls the claimer alongside claimed_at, so the claimer equality above
    // already rejects an unclaimed or re-claimed contact on its own.
    //
    // The claimer is the volunteers row, not the typed name, so two people
    // who share a name can't skip each other's contacts; the campaign check
    // keeps a contact id from another campaign out of reach entirely.
    const { data, error } = await this.admin
      .from("contacts")
      .update({
        contacted: false,
        contacted_at: null,
        claimed_by: null,
        claimed_by_volunteer_id: null,
        claimed_at: null,
      })
      .eq("id", contactId)
      .eq("campaign_id", volunteer.campaignId)
      .eq("claimed_by_volunteer_id", volunteer.volunteerId)
      .not("claimed_at", "is", null)
      .select("id");
    if (error) throw error;
    if (!data || data.length === 0) {
      throw new Error("This contact isn't currently claimed by you, so it can't be skipped.");
    }
  }

  async listActiveSupportLevels(orgId: string): Promise<SupportLevelOption[]> {
    const { data, error } = await this.admin
      .from("qomon_support_levels")
      .select("label, qomon_option_id")
      .eq("org_id", orgId)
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
    // Derived here rather than in the browser so the city lookup table never
    // ships to the client, and so improving it takes effect without a backfill.
    timezone: resolveTimezone(contact),
    tags: contact.tags,
  };
}
