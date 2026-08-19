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
    createdAt: row.created_at,
  };
}

function firstRow<T>(value: unknown): T | null {
  if (Array.isArray(value)) return (value[0] as T | undefined) || null;
  return (value as T | null) || null;
}

export class SupabaseContactRepository implements ContactRepository {
  private readonly admin = createAdminSupabaseClient();

  async claimNext(volunteerName: string): Promise<Contact | null> {
    const { data, error } = await this.admin.rpc("claim_next_contact", {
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

  async insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: ContactOutcome;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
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
      })
      .select("*")
      .single();
    if (error || !data) throw error || new Error("Interaction insert returned no record");
    return toInteraction(data as InteractionRow);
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
    totalDonations: contact.totalDonations,
    memberStatus: contact.memberStatus,
  };
}
