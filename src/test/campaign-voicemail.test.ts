import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const list = vi.fn();
const from = vi.fn(() => ({ list }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ storage: { from } }),
}));

import { hasCampaignVoicemail } from "@/lib/campaigns/voicemail";

const CAMPAIGN_ID = "00000000-0000-4000-8000-0000000000c1";

describe("hasCampaignVoicemail", () => {
  beforeEach(() => {
    // The dialer and admin campaign pages call this on every render, so it
    // must work with Twilio unconfigured (local development, previews).
    for (const name of [
      "TWILIO_ACCOUNT_SID",
      "TWILIO_API_KEY_SID",
      "TWILIO_API_KEY_SECRET",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_TWIML_APP_SID",
      "TWILIO_PHONE_NUMBER",
      "APP_BASE_URL",
    ]) {
      vi.stubEnv(name, "");
    }
    vi.stubEnv("SUPABASE_VOICEMAIL_BUCKET", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("finds the campaign's voicemail without Twilio configured", async () => {
    list.mockResolvedValue({ data: [{ name: `${CAMPAIGN_ID}.mp3` }], error: null });

    await expect(hasCampaignVoicemail(CAMPAIGN_ID)).resolves.toBe(true);
    expect(from).toHaveBeenCalledWith("voicemail");
  });

  it("uses SUPABASE_VOICEMAIL_BUCKET when set", async () => {
    vi.stubEnv("SUPABASE_VOICEMAIL_BUCKET", "campaign-audio");
    list.mockResolvedValue({ data: [], error: null });

    await expect(hasCampaignVoicemail(CAMPAIGN_ID)).resolves.toBe(false);
    expect(from).toHaveBeenCalledWith("campaign-audio");
  });
});
