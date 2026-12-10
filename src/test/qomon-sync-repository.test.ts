import { describe, expect, it } from "vitest";
import {
  toUnsyncedInteractions,
  type InteractionRow,
  type UnsyncedTargetsRow,
} from "@/lib/qomon/supabase-sync-repository";

function makeRow(id: string, overrides: Partial<InteractionRow> = {}): InteractionRow {
  return {
    id,
    contact_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    campaign_id: "campaign-1",
    call_id: null,
    volunteer_name: "Jamie",
    outcome: "reached",
    notes: null,
    support_level: null,
    update_needed: false,
    update_needed_notes: null,
    callback_requested: false,
    callback_days: [],
    callback_times: [],
    data_team_notes: null,
    created_at: "2026-11-20T00:00:00.000Z",
    ...overrides,
  };
}

function target(id: string, needsInteraction: boolean, needsSupportLevel: boolean): UnsyncedTargetsRow {
  return {
    contact_interaction_id: id,
    needs_interaction: needsInteraction,
    needs_support_level: needsSupportLevel,
  };
}

describe("toUnsyncedInteractions", () => {
  it("keeps the database's oldest-first order, not the order rows came back in", () => {
    const result = toUnsyncedInteractions(
      [target("a", true, false), target("b", true, false), target("c", true, false)],
      [makeRow("c"), makeRow("a"), makeRow("b")],
    );

    expect(result.map((entry) => entry.interaction.id)).toEqual(["a", "b", "c"]);
  });

  it("carries each interaction's needed targets through unchanged", () => {
    const result = toUnsyncedInteractions(
      [target("only-level", false, true), target("only-interaction", true, false)],
      [makeRow("only-level", { support_level: "Undecided" }), makeRow("only-interaction")],
    );

    expect(result).toMatchObject([
      { needsInteractionSync: false, needsSupportLevelSync: true },
      { needsInteractionSync: true, needsSupportLevelSync: false },
    ]);
    expect(result[0].interaction.supportLevel).toBe("Undecided");
  });

  it("drops an interaction that disappeared between the two queries instead of failing the run", () => {
    const result = toUnsyncedInteractions(
      [target("gone", true, false), target("here", true, false)],
      [makeRow("here")],
    );

    expect(result.map((entry) => entry.interaction.id)).toEqual(["here"]);
  });
});
