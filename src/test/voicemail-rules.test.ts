import { describe, expect, it } from "vitest";
import type { VoicemailMatchContext } from "@/lib/contacts/domain";
import {
  matchesCondition,
  normalizeLanguage,
  selectVoicemail,
  type CampaignVoicemail,
} from "@/phonebank/lib/campaigns/voicemail-rules";

const campaignId = "11111111-1111-4111-8111-111111111111";

function voicemail(overrides: Partial<CampaignVoicemail> = {}): CampaignVoicemail {
  return {
    id: "vm-1",
    campaignId,
    label: "Members",
    objectPath: `${campaignId}/vm-1.mp3`,
    position: 1,
    matchField: "member_status",
    matchOperator: "in",
    matchValues: ["Current (Voting)", "Current (Non-Voting)", "New (Non-Voting)"],
    ...overrides,
  };
}

function defaultVoicemail(overrides: Partial<CampaignVoicemail> = {}): CampaignVoicemail {
  return voicemail({
    id: "vm-default",
    label: "Default",
    objectPath: `${campaignId}.mp3`,
    position: 0,
    matchField: null,
    matchOperator: null,
    matchValues: null,
    ...overrides,
  });
}

function contact(overrides: Partial<VoicemailMatchContext> = {}): VoicemailMatchContext {
  return { memberStatus: "Current (Voting)", preferredLanguage: "en_US", tags: [], ...overrides };
}

describe("normalizeLanguage", () => {
  it("collapses every observed English spelling to en", () => {
    expect(normalizeLanguage("en_US")).toBe("en");
    expect(normalizeLanguage("en_CA")).toBe("en");
    expect(normalizeLanguage("English")).toBe("en");
  });

  it("collapses French to fr and leaves anything else lowercased", () => {
    expect(normalizeLanguage("fr_CA")).toBe("fr");
    expect(normalizeLanguage(" Español ")).toBe("español");
  });
});

describe("matchesCondition", () => {
  it("matches a member status listed in the rule", () => {
    expect(matchesCondition(contact({ memberStatus: "New (Non-Voting)" }), voicemail())).toBe(true);
  });

  it("does not match a member status outside the rule", () => {
    expect(matchesCondition(contact({ memberStatus: "Expired (Non-Voting)" }), voicemail())).toBe(false);
  });

  it("ignores case and surrounding whitespace on scalar fields", () => {
    expect(matchesCondition(contact({ memberStatus: "  current (voting)  " }), voicemail())).toBe(true);
  });

  it("never matches a null contact value, for in or for not_in", () => {
    const nullStatus = contact({ memberStatus: null });
    expect(matchesCondition(nullStatus, voicemail({ matchOperator: "in" }))).toBe(false);
    expect(matchesCondition(nullStatus, voicemail({ matchOperator: "not_in" }))).toBe(false);
  });

  it("treats tags in as has-any-of", () => {
    const rule = voicemail({ matchField: "tags", matchOperator: "in", matchValues: ["youth", "volunteer signup"] });
    expect(matchesCondition(contact({ tags: ["green party member", "youth"] }), rule)).toBe(true);
    expect(matchesCondition(contact({ tags: ["green party member"] }), rule)).toBe(false);
  });

  it("treats a blank contact value as unknown", () => {
    const blank = contact({ memberStatus: " " });
    expect(matchesCondition(blank, voicemail({ matchOperator: "not_in" }))).toBe(false);
  });

  it("treats tags not_in as has-none-of, and an empty tag list matches", () => {
    const rule = voicemail({ matchField: "tags", matchOperator: "not_in", matchValues: ["youth"] });
    expect(matchesCondition(contact({ tags: [] }), rule)).toBe(true);
    expect(matchesCondition(contact({ tags: ["youth"] }), rule)).toBe(false);
  });

  it("normalises language on both sides of the comparison", () => {
    const rule = voicemail({ matchField: "preferred_language", matchOperator: "in", matchValues: ["en"] });
    expect(matchesCondition(contact({ preferredLanguage: "en_CA" }), rule)).toBe(true);
    expect(matchesCondition(contact({ preferredLanguage: "English" }), rule)).toBe(true);
    expect(matchesCondition(contact({ preferredLanguage: "fr_CA" }), rule)).toBe(false);

    const storedAsLocale = voicemail({
      matchField: "preferred_language",
      matchOperator: "in",
      matchValues: ["en_US"],
    });
    expect(matchesCondition(contact({ preferredLanguage: "en_CA" }), storedAsLocale)).toBe(true);
  });
});

describe("selectVoicemail", () => {
  it("returns the first matching rule by position", () => {
    const first = voicemail({ id: "vm-first", position: 1 });
    const second = voicemail({ id: "vm-second", position: 2 });
    expect(selectVoicemail(contact(), [second, first])?.id).toBe("vm-first");
  });

  it("falls through to the default when no rule matches", () => {
    const result = selectVoicemail(contact({ memberStatus: "Expired (Non-Voting)" }), [
      voicemail(),
      defaultVoicemail(),
    ]);
    expect(result?.id).toBe("vm-default");
  });

  it("sends a contact with no member status to the default", () => {
    const result = selectVoicemail(contact({ memberStatus: null }), [voicemail(), defaultVoicemail()]);
    expect(result?.id).toBe("vm-default");
  });

  it("returns null when nothing matches and there is no default", () => {
    expect(selectVoicemail(contact({ memberStatus: "Expired (Non-Voting)" }), [voicemail()])).toBeNull();
  });

  it("returns null for an empty list", () => {
    expect(selectVoicemail(contact(), [])).toBeNull();
  });

  it("ignores the default's position when picking a rule", () => {
    const result = selectVoicemail(contact(), [defaultVoicemail({ position: 9 }), voicemail({ position: 1 })]);
    expect(result?.id).toBe("vm-1");
  });
});
