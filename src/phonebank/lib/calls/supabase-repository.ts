import { createAdminSupabaseClient } from "@/lib/supabase/admin";
import type { CallPatch, CallSession, CallStatus, VoicemailState } from "@/phonebank/lib/calls/domain";
import type { CallRepository, ReserveCallInput } from "@/phonebank/lib/calls/service";

interface AuditRow {
  id: string;
  user_id: string;
  volunteer_name: string;
  contact_id: string;
  destination_e164: string;
  conference_name: string;
  status: CallStatus;
  voicemail_state: VoicemailState;
  browser_call_sid: string | null;
  recipient_call_sid: string | null;
  connected_duration_seconds: number | null;
  created_at: string;
  updated_at: string;
  answered_at: string | null;
  ended_at: string | null;
}

function toSession(row: AuditRow): CallSession {
  return {
    id: row.id,
    userId: row.user_id,
    volunteerName: row.volunteer_name,
    contactId: row.contact_id,
    destinationE164: row.destination_e164,
    conferenceName: row.conference_name,
    status: row.status,
    voicemailState: row.voicemail_state,
    browserCallSid: row.browser_call_sid,
    recipientCallSid: row.recipient_call_sid,
    connectedDurationSeconds: row.connected_duration_seconds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    answeredAt: row.answered_at,
    endedAt: row.ended_at,
  };
}

function firstRow(value: unknown): AuditRow | null {
  if (Array.isArray(value)) return (value[0] as AuditRow | undefined) || null;
  return (value as AuditRow | null) || null;
}

export class SupabaseCallRepository implements CallRepository {
  private readonly admin = createAdminSupabaseClient();

  async reserve(input: ReserveCallInput): Promise<CallSession> {
    // The organization-checked signature, which also records the volunteer.
    const { data, error } = await this.admin.rpc("reserve_campaign_call", {
      p_org_id: input.orgId,
      p_user_id: input.userId,
      p_volunteer_id: input.volunteerId,
      p_volunteer_name: input.volunteerName,
      p_contact_id: input.contactId,
      p_campaign_id: input.campaignId,
      p_idempotency_key: input.idempotencyKey,
      p_global_call_limit: input.globalCallLimit,
    });
    const row = firstRow(data);
    if (error || !row) throw error || new Error("Call reservation returned no record");
    return toSession(row);
  }

  async findById(id: string): Promise<CallSession | null> {
    const { data, error } = await this.admin.from("call_audit").select("*").eq("id", id).maybeSingle();
    if (error) throw error;
    return data ? toSession(data as AuditRow) : null;
  }

  async findOwned(id: string, userId: string): Promise<CallSession | null> {
    const { data, error } = await this.admin
      .from("call_audit")
      .select("*")
      .eq("id", id)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    return data ? toSession(data as AuditRow) : null;
  }

  async attachBrowserSid(id: string, sid: string): Promise<void> {
    const { error } = await this.admin
      .from("call_audit")
      .update({ browser_call_sid: sid, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) throw error;
  }

  async attachRecipientSid(id: string, sid: string): Promise<void> {
    const { error } = await this.admin
      .from("call_audit")
      .update({ recipient_call_sid: sid, updated_at: new Date().toISOString() })
      .eq("id", id);
    if (error) throw error;
  }

  async claimVoicemail(id: string, userId: string): Promise<CallSession | null> {
    const now = new Date().toISOString();
    const { data, error } = await this.admin
      .from("call_audit")
      .update({
        status: "voicemail_requested",
        voicemail_state: "requested",
        voicemail_requested_at: now,
        updated_at: now,
      })
      .eq("id", id)
      .eq("user_id", userId)
      .eq("status", "active")
      .select("*")
      .maybeSingle();
    if (error) throw error;
    return data ? toSession(data as AuditRow) : null;
  }

  async transition(id: string, status: CallStatus, patch: CallPatch = {}): Promise<void> {
    const values: Record<string, string | number | null> = {
      status,
      updated_at: new Date().toISOString(),
    };
    if (patch.browserCallSid !== undefined) values.browser_call_sid = patch.browserCallSid;
    if (patch.recipientCallSid !== undefined) values.recipient_call_sid = patch.recipientCallSid;
    if (patch.voicemailState !== undefined) values.voicemail_state = patch.voicemailState;
    if (patch.connectedDurationSeconds !== undefined) {
      values.connected_duration_seconds = patch.connectedDurationSeconds;
    }
    if (patch.answeredAt !== undefined) values.answered_at = patch.answeredAt;
    if (patch.endedAt !== undefined) values.ended_at = patch.endedAt;

    const { error } = await this.admin.from("call_audit").update(values).eq("id", id);
    if (error) throw error;
  }
}

export function publicCall(session: CallSession) {
  return {
    id: session.id,
    status: session.status,
    voicemailState: session.voicemailState,
    connectedDurationSeconds: session.connectedDurationSeconds,
    createdAt: session.createdAt,
    answeredAt: session.answeredAt,
    endedAt: session.endedAt,
  };
}
