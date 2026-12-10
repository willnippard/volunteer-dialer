import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const list = vi.fn();
const from = vi.fn(() => ({ list }));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ storage: { from } }),
}));

import { listExistingVoicemailObjects } from "@/phonebank/lib/campaigns/voicemail";

const CAMPAIGN_ID = "00000000-0000-4000-8000-0000000000c1";

describe("listExistingVoicemailObjects", () => {
  beforeEach(() => {
    // The dialer and admin campaign pages call this on every render, so it
    // must work without call settings (local development, previews).
    vi.stubEnv("APP_BASE_URL", "");
    vi.stubEnv("SUPABASE_VOICEMAIL_BUCKET", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("finds recordings old and new without call settings configured", async () => {
    list.mockImplementation(async (folder: string) => ({
      data: [{ name: folder === CAMPAIGN_ID ? "recording-1.mp3" : `${CAMPAIGN_ID}.mp3` }],
      error: null,
    }));

    await expect(listExistingVoicemailObjects(CAMPAIGN_ID)).resolves.toEqual(
      new Set([`${CAMPAIGN_ID}/recording-1.mp3`, `${CAMPAIGN_ID}.mp3`]),
    );
    expect(from).toHaveBeenCalledWith("voicemail");
  });

  it("uses SUPABASE_VOICEMAIL_BUCKET when set", async () => {
    vi.stubEnv("SUPABASE_VOICEMAIL_BUCKET", "campaign-audio");
    list.mockResolvedValue({ data: [], error: null });

    await expect(listExistingVoicemailObjects(CAMPAIGN_ID)).resolves.toEqual(new Set());
    expect(from).toHaveBeenCalledWith("campaign-audio");
  });
});
