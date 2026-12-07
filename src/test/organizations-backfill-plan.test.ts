import { describe, expect, it } from "vitest";
import { planMemberships, planVolunteers } from "../../scripts/lib/organizations-backfill-plan";

describe("planVolunteers", () => {
  it("folds spellings that differ only in spacing, casing and accents into one volunteer", () => {
    const plans = planVolunteers([
      { campaignId: "c1", rawName: "Zoé Tremblay", seenAt: "2026-10-01T00:00:00Z" },
      { campaignId: "c1", rawName: "zoe  tremblay", seenAt: "2026-10-02T00:00:00Z" },
      { campaignId: "c2", rawName: " ZOÉ TREMBLAY", seenAt: null },
    ]);

    expect(plans).toHaveLength(1);
    expect(plans[0]).toMatchObject({
      nameKey: "zoe tremblay",
      campaignIds: ["c1", "c2"],
      lastSeenAt: "2026-10-02T00:00:00Z",
    });
  });

  it("names the volunteer by their most properly written spelling, even if it's rarer", () => {
    const [plan] = planVolunteers([
      { campaignId: "c1", rawName: "zoe tremblay", seenAt: null },
      { campaignId: "c1", rawName: "zoe tremblay", seenAt: null },
      { campaignId: "c1", rawName: "ZOÉ TREMBLAY", seenAt: null },
      { campaignId: "c1", rawName: "Zoé Tremblay", seenAt: null },
    ]);
    expect(plan.displayName).toBe("Zoé Tremblay");
  });

  it("falls back to the most common spelling when they're equally tidy", () => {
    const [plan] = planVolunteers([
      { campaignId: "c1", rawName: "Mary-Jane Smith", seenAt: null },
      { campaignId: "c1", rawName: "Mary-jane Smith", seenAt: null },
      { campaignId: "c1", rawName: "Mary-jane  Smith", seenAt: null },
    ]);
    expect(plan.displayName).toBe("Mary-jane Smith");
  });

  it("breaks a tie between spellings the same way on every run", () => {
    const sightings = [
      { campaignId: "c1", rawName: "sam lee", seenAt: null },
      { campaignId: "c1", rawName: "Sam Lee", seenAt: null },
    ];
    expect(planVolunteers(sightings)[0].displayName).toBe(planVolunteers([...sightings].reverse())[0].displayName);
  });

  it("keeps genuinely different names apart", () => {
    const plans = planVolunteers([
      { campaignId: "c1", rawName: "Sam L.", seenAt: null },
      { campaignId: "c1", rawName: "Sam Lee", seenAt: null },
    ]);
    expect(plans.map((plan) => plan.nameKey)).toEqual(["sam l.", "sam lee"]);
  });

  it("skips blank names", () => {
    expect(planVolunteers([{ campaignId: "c1", rawName: "   ", seenAt: null }])).toEqual([]);
  });
});

describe("planMemberships", () => {
  const staff = [
    { id: "super", name: "Will", isSuperAdmin: true },
    { id: "owner", name: "Pat", isSuperAdmin: false },
    { id: "nobody", name: "Lee", isSuperAdmin: false },
  ];

  it("makes super admins org admins and campaign owners organizers who keep their campaign rights", () => {
    const { memberships } = planMemberships(staff, ["owner", "super"]);
    expect(memberships).toEqual([
      { staffId: "super", role: "org_admin", phonebankSettings: true, phonebankLaunch: true },
      { staffId: "owner", role: "organizer", phonebankSettings: true, phonebankLaunch: true },
    ]);
  });

  it("reports staff who had no campaign access instead of inventing one", () => {
    const { unassigned } = planMemberships(staff, ["owner"]);
    expect(unassigned.map((member) => member.id)).toEqual(["nobody"]);
  });
});
