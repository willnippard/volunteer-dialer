import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const getSession = vi.fn();
const resolveVolunteerContext = vi.fn();
const getLocale = vi.fn();
const listByCampaign = vi.fn();
const listExistingVoicemailObjects = vi.fn();

vi.mock("@/lib/config", () => ({
  hasPublicSupabaseConfig: () => true,
}));
vi.mock("@/lib/auth/session", () => ({
  getSession,
  AuthorizationError: class AuthorizationError extends Error {},
}));
vi.mock("@/phonebank/lib/guards", () => ({ resolveVolunteerContext }));
vi.mock("@/lib/contacts/service", () => ({
  countRemainingContacts: async () => ({ total: 10, remaining: 4 }),
}));
vi.mock("@/lib/contacts/supabase-repository", () => ({ SupabaseContactRepository: class {} }));
vi.mock("@/lib/i18n/locale", () => ({
  getLocale,
}));
vi.mock("@/phonebank/lib/campaigns/voicemail", () => ({
  listExistingVoicemailObjects,
}));
vi.mock("@/phonebank/lib/campaigns/voicemail-repository", () => ({
  SupabaseCampaignVoicemailRepository: class {
    listByCampaign = listByCampaign;
  },
}));

const { default: DialerPage } = await import("@/app/(phonebank)/(volunteer)/dialer/page");

const campaignId = "11111111-1111-4111-8111-111111111111";

const campaign = {
  id: campaignId,
  name: "Test Campaign",
  callScript: "Hi, this is a volunteer calling.",
  simulateCalls: false,
  repeatContacts: false,
  callbacksEnabled: false,
};

describe("DialerPage", () => {
  beforeEach(() => {
    getSession.mockResolvedValue({
      id: "user-1",
      name: "Alex",
      role: "volunteer",
      campaignId,
    });
    resolveVolunteerContext.mockResolvedValue({ campaign });
    getLocale.mockResolvedValue("en");
  });

  it("falls back to no voicemail, rather than throwing, when campaign_voicemails is unmigrated", async () => {
    // Simulates the window where this code has deployed but `npm run
    // migrate` has not run yet: Supabase reports the table missing and the
    // repository rethrows (SupabaseCampaignVoicemailRepository.listByCampaign
    // does `if (error) throw error`).
    listByCampaign.mockRejectedValue(
      new Error('relation "public.campaign_voicemails" does not exist'),
    );
    listExistingVoicemailObjects.mockResolvedValue(new Set());
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});

    const element = (await DialerPage()) as ReactElement<{ voicemailAvailable: boolean }>;

    expect(element.props.voicemailAvailable).toBe(false);
    expect(logged).toHaveBeenCalled();
  });

  it("always offers voicemail when calls are simulated", async () => {
    resolveVolunteerContext.mockResolvedValue({ campaign: { ...campaign, simulateCalls: true } });

    const element = (await DialerPage()) as ReactElement<{ voicemailAvailable: boolean }>;

    expect(element.props.voicemailAvailable).toBe(true);
  });

  it("reports voicemail available once a row's object is actually present", async () => {
    listByCampaign.mockResolvedValue([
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
    listExistingVoicemailObjects.mockResolvedValue(new Set([`${campaignId}.mp3`]));

    const element = (await DialerPage()) as ReactElement<{ voicemailAvailable: boolean }>;

    expect(element.props.voicemailAvailable).toBe(true);
  });
});
