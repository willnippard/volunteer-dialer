import { buildSearchText, type WalkIn } from "@/lib/check-in/domain";
import type { CheckInRepository, DoorCandidate, PendingQomonPush } from "@/lib/check-in/service";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

interface CandidateRow {
  id: string;
  qomon_id: number | string | null;
  first_name: string;
  last_name: string;
  city: string | null;
  membership_status: string | null;
  registered: boolean;
  is_member?: boolean;
  checked_in_at?: string | null;
  checked_in_by?: string | null;
}

interface PendingRow {
  check_in_id: string;
  qomon_id: number | string | null;
  checked_in_by: string;
  checked_in_at: string;
}

// qomon_id is a Postgres bigint, which PostgREST may serialize as a string.
// Number() normalizes that, but null has to survive as null: a walk-in with no
// Qomon contact must not become contact 0.
function toQomonId(value: number | string | null): number | null {
  return value === null ? null : Number(value);
}

function toCandidate(row: CandidateRow): DoorCandidate {
  return {
    id: row.id,
    qomonId: toQomonId(row.qomon_id),
    firstName: row.first_name,
    lastName: row.last_name,
    city: row.city,
    membershipStatus: row.membership_status,
    registered: row.registered,
    isMember: row.is_member ?? false,
    checkedInAt: row.checked_in_at ?? null,
    checkedInBy: row.checked_in_by ?? null,
  };
}

export class SupabaseCheckInRepository implements CheckInRepository {
  private readonly admin = createAdminSupabaseClient();

  async searchContacts(
    tokens: string[],
    eventKey: string,
    limit: number,
  ): Promise<DoorCandidate[]> {
    const { data, error } = await this.admin.rpc("event_contact_search", {
      p_event_key: eventKey,
      p_tokens: tokens,
      p_limit: limit,
    });
    if (error) throw error;
    return ((data as CandidateRow[] | null) || []).map(toCandidate);
  }

  async checkIn(eventKey: string, contactIds: string[], staffName: string): Promise<string[]> {
    const { data, error } = await this.admin.rpc("event_check_in", {
      p_event_key: eventKey,
      p_contact_ids: contactIds,
      p_staff_name: staffName,
    });
    if (error) throw error;
    return ((data as { event_contact_id: string }[] | null) || []).map(
      (row) => row.event_contact_id,
    );
  }

  async createWalkIn(walkIn: WalkIn): Promise<DoorCandidate> {
    const { data, error } = await this.admin
      .from("event_contacts")
      .insert({
        first_name: walkIn.firstName,
        last_name: walkIn.lastName,
        email: walkIn.email,
        mobile_e164: walkIn.mobileE164,
        notes: walkIn.notes,
        source: "walk_in",
        search_text: buildSearchText(walkIn.firstName, walkIn.lastName),
      })
      .select()
      .single();
    if (error) throw error;
    return toCandidate(data as CandidateRow);
  }

  async listPendingQomonPushes(eventKey: string): Promise<PendingQomonPush[]> {
    const { data, error } = await this.admin.rpc("event_pending_qomon_pushes", {
      p_event_key: eventKey,
    });
    if (error) throw error;
    return ((data as PendingRow[] | null) || []).map((row) => ({
      checkInId: row.check_in_id,
      qomonId: toQomonId(row.qomon_id),
      checkedInBy: row.checked_in_by,
      checkedInAt: row.checked_in_at,
    }));
  }

  async markPushed(checkInId: string): Promise<void> {
    // Clearing qomon_error matters: a row that failed earlier and succeeded on
    // retry should stop showing up as a problem in the pending count.
    const { error } = await this.admin
      .from("event_check_ins")
      .update({ qomon_synced_at: new Date().toISOString(), qomon_error: null })
      .eq("id", checkInId);
    if (error) throw error;
  }

  async markPushFailed(checkInId: string, message: string): Promise<void> {
    // qomon_synced_at stays null, so the row is picked up again next pass.
    const { error } = await this.admin
      .from("event_check_ins")
      .update({ qomon_error: message })
      .eq("id", checkInId);
    if (error) throw error;
  }

  async stats(
    eventKey: string,
  ): Promise<{ checkedIn: number; registered: number; noShows: number; pendingSync: number }> {
    const { data, error } = await this.admin.rpc("event_check_in_stats", {
      p_event_key: eventKey,
    });
    if (error) throw error;
    const row = ((data as Record<string, number | string>[] | null) || [])[0];
    return {
      checkedIn: Number(row?.checked_in ?? 0),
      registered: Number(row?.registered ?? 0),
      noShows: Number(row?.no_shows ?? 0),
      pendingSync: Number(row?.pending_sync ?? 0),
    };
  }
}
