import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

const getSession = vi.fn();
const getCampaignOrThrow = vi.fn();
const getLocale = vi.fn();
const listByCampaign = vi.fn();
const listExistingVoicemailObjects = vi.fn();

vi.mock("@/lib/config", () => ({
  hasPublicSupabaseConfig: () => true,
}));
vi.mock("@/lib/auth/session", () => ({
  getSession,
}));
vi.mock("@/lib/campaigns/service", () => ({
  getCampaignOrThrow,
  // Mirrors the real class -- if the page's catch block ever does reach an
  // `instanceof CampaignServiceError` check, a fake object here would mask
  // whatever error actually occurred instead of surfacing it.
  CampaignServiceError: class CampaignServiceError extends Error {
    constructor(
      public readonly code: string,
      message: string,
    ) {
      super(message);
      this.name = "CampaignServiceError";
    }
  },
}));
vi.mock("@/lib/campaigns/supabase-repository", () => ({
  SupabaseCampaignRepository: class {},
}));
vi.mock("@/lib/i18n/locale", () => ({
  getLocale,
}));
vi.mock("@/lib/campaigns/voicemail", () => ({
  listExistingVoicemailObjects,
}));
vi.mock("@/lib/campaigns/voicemail-repository", () => ({
  SupabaseCampaignVoicemailRepository: class {
    listByCampaign = listByCampaign;
  },
}));

const { default: DialerPage } = await import("@/app/(volunteer)/dialer/page");

const campaignId = "11111111-1111-4111-8111-111111111111";

describe("DialerPage", () => {
  beforeEach(() => {
    getSession.mockResolvedValue({
      id: "user-1",
      name: "Alex",
      role: "volunteer",
      campaignId,
    });
    getCampaignOrThrow.mockResolvedValue({
      id: campaignId,
      name: "Test Campaign",
      slug: "test-campaign",
      callScript: "Hi, this is a volunteer calling.",
      isActive: true,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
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

    const element = (await DialerPage()) as ReactElement<{ voicemailAvailable: boolean }>;

    expect(element.props.voicemailAvailable).toBe(false);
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
