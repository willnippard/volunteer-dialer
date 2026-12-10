import type { VolunteerRef } from "@/lib/contacts/service";
import {
  canTransition,
  type CallPatch,
  type CallSession,
  type CallStatus,
} from "@/phonebank/lib/calls/domain";

export interface ReserveCallInput {
  orgId: string;
  userId: string;
  volunteerId: string;
  volunteerName: string;
  contactId: string;
  campaignId: string;
  idempotencyKey: string;
  globalCallLimit: number;
}

export interface CreateCallInput {
  contactId: string;
  idempotencyKey: string;
  // The per-login session id: one active call per signed-in browser.
  sessionId: string;
  volunteer: VolunteerRef;
  globalCallLimit: number;
}

export interface RecipientCallInput {
  sessionId: string;
  destinationE164: string;
  conferenceName: string;
}

export interface CallRepository {
  reserve(input: ReserveCallInput): Promise<CallSession>;
  findOwned(id: string, userId: string): Promise<CallSession | null>;
  attachBrowserSid(id: string, sid: string): Promise<void>;
  attachRecipientSid(id: string, sid: string): Promise<void>;
  claimVoicemail(id: string, userId: string): Promise<CallSession | null>;
  transition(id: string, status: CallStatus, patch?: CallPatch): Promise<void>;
}

export interface VoiceProvider {
  createRecipientCall(input: RecipientCallInput): Promise<{ sid: string }>;
  endCall(sid: string): Promise<void>;
  redirectCall(sid: string, twiml: string): Promise<void>;
}

export type CallServiceErrorCode =
  | "INVALID_CONTACT_ID"
  | "INVALID_IDEMPOTENCY_KEY"
  | "CALL_NOT_FOUND"
  | "CALL_NOT_READY";

export class CallServiceError extends Error {
  constructor(
    public readonly code: CallServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "CallServiceError";
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function createCallSession(
  input: CreateCallInput,
  repository: CallRepository,
): Promise<CallSession> {
  if (!UUID_PATTERN.test(input.contactId)) {
    throw new CallServiceError("INVALID_CONTACT_ID", "Choose a contact before calling.");
  }
  if (!UUID_PATTERN.test(input.idempotencyKey)) {
    throw new CallServiceError("INVALID_IDEMPOTENCY_KEY", "Refresh the page and try again.");
  }

  return repository.reserve({
    orgId: input.volunteer.orgId,
    userId: input.sessionId,
    volunteerId: input.volunteer.volunteerId,
    volunteerName: input.volunteer.volunteerName,
    contactId: input.contactId,
    campaignId: input.volunteer.campaignId,
    idempotencyKey: input.idempotencyKey,
    globalCallLimit: input.globalCallLimit,
  });
}

export async function getOwnedCall(
  id: string,
  userId: string,
  repository: CallRepository,
): Promise<CallSession> {
  const session = await repository.findOwned(id, userId);
  if (!session) {
    throw new CallServiceError("CALL_NOT_FOUND", "This call is no longer available.");
  }
  return session;
}

export async function startRecipientLeg(
  input: { id: string; userId: string },
  repository: CallRepository,
  voice: VoiceProvider,
): Promise<CallSession> {
  const session = await getOwnedCall(input.id, input.userId, repository);
  if (session.recipientCallSid) return session;
  if (!canTransition(session.status, "ringing")) {
    throw new CallServiceError("CALL_NOT_READY", "The call is not ready to dial.");
  }

  const recipient = await voice.createRecipientCall({
    sessionId: session.id,
    destinationE164: session.destinationE164,
    conferenceName: session.conferenceName,
  });

  await repository.attachRecipientSid(session.id, recipient.sid);
  await repository.transition(session.id, "ringing");
  return getOwnedCall(session.id, input.userId, repository);
}

export async function hangUpOwnedCall(
  input: { id: string; userId: string },
  repository: CallRepository,
  voice: VoiceProvider,
): Promise<CallSession> {
  const session = await getOwnedCall(input.id, input.userId, repository);
  if (session.recipientCallSid) await voice.endCall(session.recipientCallSid);

  const finalStatus: CallStatus = ["active", "voicemail_requested", "voicemail_playing"].includes(
    session.status,
  )
    ? "completed"
    : "canceled";
  if (canTransition(session.status, finalStatus)) {
    await repository.transition(session.id, finalStatus, { endedAt: new Date().toISOString() });
  }
  return getOwnedCall(session.id, input.userId, repository);
}

export async function leaveVoicemailOwnedCall(
  input: { id: string; userId: string; twiml: (session: CallSession) => Promise<string> },
  repository: CallRepository,
  voice: VoiceProvider,
): Promise<CallSession> {
  const session = await repository.claimVoicemail(input.id, input.userId);
  if (!session) {
    throw new CallServiceError("CALL_NOT_READY", "Voicemail is not available for this call.");
  }

  if (!session.recipientCallSid) {
    await repository.transition(session.id, "active", { voicemailState: "failed" });
    throw new CallServiceError("CALL_NOT_READY", "The recipient is no longer connected.");
  }

  // The factory runs here, after ownership is confirmed, so it can select a
  // recording from the verified session's contact. claimVoicemail has already
  // moved the row, so a failure in the factory has to roll back exactly like
  // a redirect failure does -- otherwise the call is stranded in
  // voicemail_requested with no way forward.
  let twiml: string;
  try {
    twiml = await input.twiml(session);
  } catch (error) {
    await repository.transition(session.id, "active", { voicemailState: "failed" });
    throw error;
  }

  try {
    await voice.redirectCall(session.recipientCallSid, twiml);
    await repository.transition(session.id, "completed", {
      voicemailState: "playing",
    });
  } catch (error) {
    await repository.transition(session.id, "active", { voicemailState: "failed" });
    throw error;
  }

  return getOwnedCall(session.id, input.userId, repository);
}
