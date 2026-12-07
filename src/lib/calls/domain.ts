export const CALL_STATUSES = [
  "preparing",
  "connecting",
  "ringing",
  "active",
  "voicemail_requested",
  "voicemail_playing",
  "completed",
  "busy",
  "no_answer",
  "failed",
  "canceled",
] as const;

export type CallStatus = (typeof CALL_STATUSES)[number];

export const TERMINAL_CALL_STATUSES = [
  "completed",
  "busy",
  "no_answer",
  "failed",
  "canceled",
] as const satisfies readonly CallStatus[];

const terminal = new Set<CallStatus>(TERMINAL_CALL_STATUSES);

const transitions: Record<CallStatus, ReadonlySet<CallStatus>> = {
  preparing: new Set(["connecting", "ringing", "failed", "canceled"]),
  connecting: new Set(["ringing", "active", "failed", "canceled"]),
  ringing: new Set(["active", "busy", "no_answer", "failed", "canceled"]),
  active: new Set(["voicemail_requested", "completed", "failed", "canceled"]),
  voicemail_requested: new Set(["active", "voicemail_playing", "completed", "failed"]),
  voicemail_playing: new Set(["completed", "failed"]),
  completed: new Set(),
  busy: new Set(),
  no_answer: new Set(),
  failed: new Set(),
  canceled: new Set(),
};

export function canTransition(from: CallStatus, to: CallStatus): boolean {
  return from === to || transitions[from].has(to);
}

export function isCallActive(status: CallStatus): boolean {
  return !terminal.has(status) && status !== "voicemail_playing";
}

export type VoicemailState = "not_requested" | "requested" | "playing" | "completed" | "failed";

export interface CallSession {
  id: string;
  userId: string;
  volunteerName: string;
  contactId: string;
  destinationE164: string;
  conferenceName: string;
  status: CallStatus;
  voicemailState: VoicemailState;
  browserCallSid: string | null;
  recipientCallSid: string | null;
  connectedDurationSeconds: number | null;
  createdAt: string;
  // When the status last changed; a simulated call uses it to time the ring.
  updatedAt: string;
  answeredAt: string | null;
  endedAt: string | null;
}

export type CallPatch = Partial<
  Pick<
    CallSession,
    | "browserCallSid"
    | "recipientCallSid"
    | "voicemailState"
    | "connectedDurationSeconds"
    | "answeredAt"
    | "endedAt"
  >
>;
