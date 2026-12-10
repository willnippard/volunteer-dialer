import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallSession } from "@/phonebank/lib/calls/domain";

const requireVolunteerIdentity = vi.fn();
const callSettingsForSession = vi.fn();
const leaveVoicemailOwnedCall = vi.fn();
const createVoicemailSignedUrl = vi.fn();
const getVoicemailMatchContext = vi.fn();
const listByCampaign = vi.fn();

vi.mock("@/phonebank/lib/guards", () => ({ requireVolunteerIdentity }));
vi.mock("@/phonebank/lib/calls/service", () => ({
  leaveVoicemailOwnedCall,
  CallServiceError: class CallServiceError extends Error {},
}));
vi.mock("@/phonebank/lib/calls/simulated", () => ({
  callSettingsForSession,
  voiceProviderForCampaign: async () => ({}),
}));
vi.mock("@/phonebank/lib/calls/supabase-repository", () => ({
  SupabaseCallRepository: class {},
  publicCall: (call: unknown) => call,
}));
vi.mock("@/lib/twilio/client", () => ({ webhookUrl: (path: string) => `http://localhost:3000${path}` }));
vi.mock("@/phonebank/lib/campaigns/voicemail", () => ({ createVoicemailSignedUrl }));
vi.mock("@/lib/contacts/supabase-repository", () => ({
  SupabaseContactRepository: class {
    getVoicemailMatchContext = getVoicemailMatchContext;
  },
}));
vi.mock("@/phonebank/lib/campaigns/voicemail-repository", () => ({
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
    requireVolunteerIdentity.mockResolvedValue({ session: { id: "user-1", orgId: "org-1", campaignId } });
    callSettingsForSession.mockResolvedValue({ orgId: "org-1", simulateCalls: false });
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

  it("needs no recording on a simulated call", async () => {
    callSettingsForSession.mockResolvedValue({ orgId: "org-1", simulateCalls: true });
    listByCampaign.mockResolvedValue([]);

    await POST(new Request("http://localhost/api/calls/x/voicemail", { method: "POST" }), params());

    await expect(capturedTwiml()).resolves.toContain("simulated-voicemail.mp3");
    expect(getVoicemailMatchContext).not.toHaveBeenCalled();
  });
});
