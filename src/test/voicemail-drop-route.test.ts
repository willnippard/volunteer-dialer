import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallSession } from "@/lib/calls/domain";

const requireVolunteerSession = vi.fn();
const leaveVoicemailOwnedCall = vi.fn();
const createVoicemailSignedUrl = vi.fn();
const getVoicemailMatchContext = vi.fn();
const listByCampaign = vi.fn();

vi.mock("@/lib/auth/session", () => ({
  requireVolunteerSession,
  // safeErrorResponse does `error instanceof AuthorizationError`; without a
  // real class here that check itself throws and masks whatever error
  // actually occurred. Exporting it lets real failures in this file report
  // their actual cause instead of an instanceof crash.
  AuthorizationError: class AuthorizationError extends Error {},
}));
vi.mock("@/lib/calls/service", () => ({
  leaveVoicemailOwnedCall,
  // safeErrorResponse does `error instanceof CallServiceError`; the same trap
  // as AuthorizationError above -- without a real class here, that check
  // itself throws and masks whatever error actually occurred.
  CallServiceError: class CallServiceError extends Error {},
}));
vi.mock("@/lib/config", () => ({
  // The route reaches getServerConfig() directly (unlike sibling routes,
  // which only reach it through an already-mocked module), so it needs its
  // own mock rather than relying on a developer's shell having .env.local
  // sourced. A fixed value keeps the test hermetic on a fresh clone and in
  // CI.
  getServerConfig: () => ({ appBaseUrl: "http://localhost:3000" }),
}));
vi.mock("@/lib/calls/supabase-repository", () => ({
  SupabaseCallRepository: class {},
  publicCall: (call: unknown) => call,
}));
vi.mock("@/lib/twilio/client", () => ({ createTwilioVoiceProvider: () => ({}) }));
vi.mock("@/lib/campaigns/voicemail", () => ({ createVoicemailSignedUrl }));
vi.mock("@/lib/contacts/supabase-repository", () => ({
  SupabaseContactRepository: class {
    getVoicemailMatchContext = getVoicemailMatchContext;
  },
}));
vi.mock("@/lib/campaigns/voicemail-repository", () => ({
  SupabaseCampaignVoicemailRepository: class {
    listByCampaign = listByCampaign;
  },
}));

const { POST } = await import("@/app/api/calls/[id]/voicemail/route");

const campaignId = "11111111-1111-4111-8111-111111111111";
const contactId = "44444444-4444-4444-8444-444444444444";
const callId = "22222222-2222-4222-8222-222222222222";

const session = { id: callId, contactId } as CallSession;

function params() {
  return { params: Promise.resolve({ id: callId }) };
}

// Runs the factory the route handed to leaveVoicemailOwnedCall.
async function capturedTwiml(): Promise<string> {
  const input = leaveVoicemailOwnedCall.mock.calls[0][0];
  return input.twiml(session);
}

describe("POST /api/calls/[id]/voicemail", () => {
  beforeEach(() => {
    requireVolunteerSession.mockResolvedValue({ id: "user-1", campaignId });
    leaveVoicemailOwnedCall.mockResolvedValue({ id: callId });
    createVoicemailSignedUrl.mockResolvedValue("https://signed.example/audio.mp3");
    getVoicemailMatchContext.mockResolvedValue({
      campaignId,
      memberStatus: "Expired (Non-Voting)",
      preferredLanguage: "en_US",
      tags: [],
    });
    listByCampaign.mockResolvedValue([
      {
        id: "vm-members",
        campaignId,
        label: "Members",
        objectPath: `${campaignId}/vm-members.mp3`,
        position: 1,
        matchField: "member_status",
        matchOperator: "in",
        matchValues: ["Current (Voting)"],
      },
      {
        id: "vm-default",
        campaignId,
        label: "Default",
        objectPath: `${campaignId}.mp3`,
        position: 0,
        matchField: null,
        matchOperator: null,
        matchValues: null,
      },
    ]);
  });

  it("signs the default recording for a contact no rule matches", async () => {
    await POST(new Request("http://localhost/api/calls/x/voicemail", { method: "POST" }), params());
    const twiml = await capturedTwiml();

    expect(createVoicemailSignedUrl).toHaveBeenCalledWith(`${campaignId}.mp3`);
    expect(twiml).toContain("https://signed.example/audio.mp3");
  });

  it("signs the matching recording when a rule fires", async () => {
    getVoicemailMatchContext.mockResolvedValue({
      campaignId,
      memberStatus: "Current (Voting)",
      preferredLanguage: "en_US",
      tags: [],
    });

    await POST(new Request("http://localhost/api/calls/x/voicemail", { method: "POST" }), params());
    await capturedTwiml();

    expect(createVoicemailSignedUrl).toHaveBeenCalledWith(`${campaignId}/vm-members.mp3`);
  });

  it("refuses when the contact belongs to another campaign", async () => {
    getVoicemailMatchContext.mockResolvedValue({
      campaignId: "99999999-9999-4999-8999-999999999999",
      memberStatus: "Current (Voting)",
      preferredLanguage: "en_US",
      tags: [],
    });

    await POST(new Request("http://localhost/api/calls/x/voicemail", { method: "POST" }), params());
    await expect(capturedTwiml()).rejects.toThrow("Voicemail media is unavailable");
  });

  it("refuses when the campaign has no recording at all", async () => {
    listByCampaign.mockResolvedValue([]);

    await POST(new Request("http://localhost/api/calls/x/voicemail", { method: "POST" }), params());
    await expect(capturedTwiml()).rejects.toThrow("Voicemail media is unavailable");
  });
});
