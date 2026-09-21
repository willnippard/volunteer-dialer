import { describe, expect, it } from "vitest";
import { planReassignment } from "../../scripts/lib/reassign-plan";

const TARGET = "target-campaign";

describe("planReassignment", () => {
  it("moves contacts that belong to another campaign", () => {
    const plan = planReassignment(
      [1, 2],
      [
        { qomonId: 1, campaignId: "ontario", contacted: false },
        { qomonId: 2, campaignId: "ontario", contacted: false },
      ],
      TARGET,
    );
    expect(plan.move).toEqual([1, 2]);
    expect(plan.alreadyInTarget).toEqual([]);
    expect(plan.missing).toEqual([]);
  });

  it("leaves contacts that are already in the target alone", () => {
    const plan = planReassignment(
      [1, 2],
      [
        { qomonId: 1, campaignId: TARGET, contacted: false },
        { qomonId: 2, campaignId: "ontario", contacted: false },
      ],
      TARGET,
    );
    expect(plan.move).toEqual([2]);
    expect(plan.alreadyInTarget).toEqual([1]);
  });

  it("reports requested contacts with no row in the database", () => {
    const plan = planReassignment([1, 2], [{ qomonId: 1, campaignId: "ontario", contacted: false }], TARGET);
    expect(plan.move).toEqual([1]);
    expect(plan.missing).toEqual([2]);
  });

  it("groups what is moving by the campaign it is moving out of, largest first", () => {
    const plan = planReassignment(
      [1, 2, 3],
      [
        { qomonId: 1, campaignId: "bc", contacted: false },
        { qomonId: 2, campaignId: "ontario", contacted: false },
        { qomonId: 3, campaignId: "ontario", contacted: false },
      ],
      TARGET,
    );
    expect(plan.sources).toEqual([
      { campaignId: "ontario", total: 2, contacted: 0 },
      { campaignId: "bc", total: 1, contacted: 0 },
    ]);
  });

  // Already-called contacts keep contacted = true when they move, so they
  // stay out of the new campaign's queue. Counting them is what tells the
  // operator how much of the list is already spent.
  it("counts how many of the moving contacts have already been called", () => {
    const plan = planReassignment(
      [1, 2, 3],
      [
        { qomonId: 1, campaignId: "ontario", contacted: true },
        { qomonId: 2, campaignId: "ontario", contacted: false },
        { qomonId: 3, campaignId: TARGET, contacted: true },
      ],
      TARGET,
    );
    expect(plan.contactedMoving).toBe(1);
    expect(plan.sources).toEqual([{ campaignId: "ontario", total: 2, contacted: 1 }]);
  });

  it("ignores a qomon_id repeated in the source list", () => {
    const plan = planReassignment([1, 1], [{ qomonId: 1, campaignId: "ontario", contacted: false }], TARGET);
    expect(plan.move).toEqual([1]);
  });

  it("returns an empty plan for no requested contacts", () => {
    expect(planReassignment([], [], TARGET)).toEqual({
      move: [],
      alreadyInTarget: [],
      missing: [],
      contactedMoving: 0,
      sources: [],
    });
  });
});
