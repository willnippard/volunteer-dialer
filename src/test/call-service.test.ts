import { describe, expect, it } from "vitest";
import {
  createCallSession,
  getOwnedCall,
  hangUpOwnedCall,
  leaveVoicemailOwnedCall,
  startRecipientLeg,
  type CallRepository,
  type RecipientCallInput,
  type ReserveCallInput,
  type VoiceProvider,
} from "@/phonebank/lib/calls/service";
import type { CallPatch, CallSession, CallStatus } from "@/phonebank/lib/calls/domain";
import type { VolunteerRef } from "@/lib/contacts/service";

const contactId = "44444444-4444-4444-8444-444444444444";

const baseSession: CallSession = {
  id: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  volunteerName: "Jamie Rivera",
  contactId,
  destinationE164: "+14165550198",
  conferenceName: "call_11111111111141118111111111111111",
  status: "preparing",
  voicemailState: "not_requested",
  browserCallSid: null,
  recipientCallSid: null,
  connectedDurationSeconds: null,
  createdAt: "2026-08-18T12:00:00.000Z",
  updatedAt: "2026-08-18T12:00:00.000Z",
  answeredAt: null,
  endedAt: null,
};

const volunteer: VolunteerRef = {
  orgId: "org-1",
  campaignId: "campaign-1",
  volunteerId: "volunteer-1",
  volunteerName: "Jamie Rivera",
};

class MemoryRepository implements CallRepository {
  sessions = new Map<string, CallSession>();
  idempotency = new Map<string, string>();
  reserveCount = 0;
  reservedInputs: ReserveCallInput[] = [];

  async reserve(input: ReserveCallInput): Promise<CallSession> {
    this.reserveCount += 1;
    this.reservedInputs.push(input);
    const key = `${input.userId}:${input.idempotencyKey}`;
    const existingId = this.idempotency.get(key);
    if (existingId) return this.sessions.get(existingId)!;

    const session = {
      ...baseSession,
      userId: input.userId,
      volunteerName: input.volunteerName,
      contactId: input.contactId,
    };
    this.sessions.set(session.id, session);
    this.idempotency.set(key, session.id);
    return session;
  }

  async findOwned(id: string, userId: string): Promise<CallSession | null> {
    const session = this.sessions.get(id);
    return session?.userId === userId ? session : null;
  }

  async attachBrowserSid(id: string, sid: string): Promise<void> {
    const session = this.sessions.get(id)!;
    this.sessions.set(id, { ...session, browserCallSid: sid });
  }

  async attachRecipientSid(id: string, sid: string): Promise<void> {
    const session = this.sessions.get(id)!;
    this.sessions.set(id, { ...session, recipientCallSid: sid });
  }

  async claimVoicemail(id: string, userId: string): Promise<CallSession | null> {
    const session = await this.findOwned(id, userId);
    if (!session || session.status !== "active") return null;
    const claimed: CallSession = {
      ...session,
      status: "voicemail_requested",
      voicemailState: "requested",
    };
    this.sessions.set(id, claimed);
    return claimed;
  }

  async transition(id: string, status: CallStatus, patch: CallPatch = {}): Promise<void> {
    const session = this.sessions.get(id)!;
    this.sessions.set(id, { ...session, ...patch, status });
  }
}

class MemoryVoiceProvider implements VoiceProvider {
  recipientCalls: RecipientCallInput[] = [];
  endedSids: string[] = [];
  redirects: Array<{ sid: string; twiml: string }> = [];
  redirectError: Error | null = null;

  async createRecipientCall(input: RecipientCallInput): Promise<{ sid: string }> {
    this.recipientCalls.push(input);
    return { sid: "CAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
  }

  async endCall(sid: string): Promise<void> {
    this.endedSids.push(sid);
  }

  async redirectCall(sid: string, twiml: string): Promise<void> {
    if (this.redirectError) throw this.redirectError;
    this.redirects.push({ sid, twiml });
  }
}

describe("call orchestration", () => {
  it("rejects a malformed contact id before reserving an audit row", async () => {
    const repository = new MemoryRepository();

    await expect(
      createCallSession(
        {
          contactId: "not-a-uuid",
          idempotencyKey: "33333333-3333-4333-8333-333333333333",
          sessionId: baseSession.userId,
          volunteer,
          globalCallLimit: 20,
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONTACT_ID" });
    expect(repository.reserveCount).toBe(0);
  });

  it("returns the existing reservation for a repeated idempotency key", async () => {
    const repository = new MemoryRepository();
    const input = {
      contactId,
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
      sessionId: baseSession.userId,
      volunteer,
      globalCallLimit: 20,
    };

    const first = await createCallSession(input, repository);
    const second = await createCallSession(input, repository);

    expect(second.id).toBe(first.id);
    expect(repository.sessions.size).toBe(1);
  });

  it("passes the volunteer's organization, campaign and identity through to the repository", async () => {
    const repository = new MemoryRepository();

    await createCallSession(
      {
        contactId,
        idempotencyKey: "33333333-3333-4333-8333-333333333333",
        sessionId: baseSession.userId,
        volunteer: { ...volunteer, campaignId: "campaign-9" },
        globalCallLimit: 20,
      },
      repository,
    );

    expect(repository.reservedInputs[0]).toEqual({
      orgId: "org-1",
      // The per-login session id owns the call, one active call per browser.
      userId: baseSession.userId,
      volunteerId: "volunteer-1",
      volunteerName: "Jamie Rivera",
      contactId,
      campaignId: "campaign-9",
      idempotencyKey: "33333333-3333-4333-8333-333333333333",
      globalCallLimit: 20,
    });
  });

  it("does not expose a call session to another volunteer", async () => {
    const repository = new MemoryRepository();
    repository.sessions.set(baseSession.id, baseSession);

    await expect(
      getOwnedCall(baseSession.id, "99999999-9999-4999-8999-999999999999", repository),
    ).rejects.toMatchObject({ code: "CALL_NOT_FOUND" });
  });

  it("dials the stored destination instead of accepting a second browser destination", async () => {
    const repository = new MemoryRepository();
    const voice = new MemoryVoiceProvider();
    repository.sessions.set(baseSession.id, { ...baseSession, status: "connecting" });

    const result = await startRecipientLeg(
      { id: baseSession.id, userId: baseSession.userId },
      repository,
      voice,
    );

    expect(result.recipientCallSid).toBe("CAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(voice.recipientCalls).toEqual([
      {
        sessionId: baseSession.id,
        destinationE164: "+14165550198",
        conferenceName: baseSession.conferenceName,
      },
    ]);
  });

  it("ends the recipient leg and finalizes an answered call", async () => {
    const repository = new MemoryRepository();
    const voice = new MemoryVoiceProvider();
    repository.sessions.set(baseSession.id, {
      ...baseSession,
      status: "active",
      recipientCallSid: "CAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });

    await hangUpOwnedCall(
      { id: baseSession.id, userId: baseSession.userId },
      repository,
      voice,
    );

    expect(voice.endedSids).toEqual(["CAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]);
    expect(repository.sessions.get(baseSession.id)?.status).toBe("completed");
  });

  it("finalizes an answered call when hang-up races with voicemail request", async () => {
    const repository = new MemoryRepository();
    const voice = new MemoryVoiceProvider();
    repository.sessions.set(baseSession.id, {
      ...baseSession,
      status: "voicemail_requested",
      voicemailState: "requested",
      recipientCallSid: "CAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });

    await hangUpOwnedCall(
      { id: baseSession.id, userId: baseSession.userId },
      repository,
      voice,
    );

    expect(repository.sessions.get(baseSession.id)?.status).toBe("completed");
  });

  it("redirects an active recipient and releases the volunteer's call slot", async () => {
    const repository = new MemoryRepository();
    const voice = new MemoryVoiceProvider();
    repository.sessions.set(baseSession.id, {
      ...baseSession,
      status: "active",
      recipientCallSid: "CAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });

    const result = await leaveVoicemailOwnedCall(
      {
        id: baseSession.id,
        userId: baseSession.userId,
        twiml: async () => "<Response><Play>signed.mp3</Play></Response>",
      },
      repository,
      voice,
    );

    expect(voice.redirects).toEqual([
      {
        sid: "CAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        twiml: "<Response><Play>signed.mp3</Play></Response>",
      },
    ]);
    expect(result.status).toBe("completed");
    expect(result.voicemailState).toBe("playing");
  });

  it("keeps the volunteer active when Twilio rejects voicemail handoff", async () => {
    const repository = new MemoryRepository();
    const voice = new MemoryVoiceProvider();
    voice.redirectError = new Error("provider unavailable");
    repository.sessions.set(baseSession.id, {
      ...baseSession,
      status: "active",
      recipientCallSid: "CAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });

    await expect(
      leaveVoicemailOwnedCall(
        { id: baseSession.id, userId: baseSession.userId, twiml: async () => "<Response />" },
        repository,
        voice,
      ),
    ).rejects.toThrow("provider unavailable");

    expect(repository.sessions.get(baseSession.id)).toMatchObject({
      status: "active",
      voicemailState: "failed",
    });
  });

  it("builds the TwiML from the claimed session, not the caller's guess", async () => {
    const repository = new MemoryRepository();
    const voice = new MemoryVoiceProvider();
    repository.sessions.set(baseSession.id, {
      ...baseSession,
      status: "active",
      recipientCallSid: "CAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    const seen: string[] = [];

    await leaveVoicemailOwnedCall(
      {
        id: baseSession.id,
        userId: baseSession.userId,
        twiml: async (session) => {
          seen.push(session.contactId);
          return "<Response />";
        },
      },
      repository,
      voice,
    );

    expect(seen).toEqual([contactId]);
  });

  it("keeps the volunteer active when the TwiML factory fails", async () => {
    const repository = new MemoryRepository();
    const voice = new MemoryVoiceProvider();
    repository.sessions.set(baseSession.id, {
      ...baseSession,
      status: "active",
      recipientCallSid: "CAbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });

    await expect(
      leaveVoicemailOwnedCall(
        {
          id: baseSession.id,
          userId: baseSession.userId,
          twiml: async () => {
            throw new Error("Voicemail media is unavailable");
          },
        },
        repository,
        voice,
      ),
    ).rejects.toThrow("Voicemail media is unavailable");

    // claimVoicemail already moved the row to voicemail_requested, so without
    // the rollback the call would be stranded there.
    const session = repository.sessions.get(baseSession.id);
    expect(session?.status).toBe("active");
    expect(session?.voicemailState).toBe("failed");
    expect(voice.redirects).toEqual([]);
  });
});
