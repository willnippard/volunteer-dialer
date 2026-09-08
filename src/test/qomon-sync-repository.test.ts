import { describe, expect, it } from "vitest";
import {
  selectUnsyncedInteractions,
  UNSYNCED_INTERACTIONS_LIMIT,
  type InteractionRow,
  type SyncLogRow,
} from "@/lib/qomon/supabase-sync-repository";

function makeRow(id: string, createdAt: string, overrides: Partial<InteractionRow> = {}): InteractionRow {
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
    data_team_notes: null,
    custom_field_answers: [],
    created_at: createdAt,
    ...overrides,
  };
}

describe("selectUnsyncedInteractions", () => {
  it("still surfaces a newer unsynced interaction when far more than UNSYNCED_INTERACTIONS_LIMIT older rows have already synced", () => {
    // Regression test for the review finding: contact_interactions is
    // append-only, and the "still needs syncing" filter used to run AFTER
    // the row-count limit was applied to the raw query, instead of before.
    // That meant once more than UNSYNCED_INTERACTIONS_LIMIT (500)
    // already-synced rows existed, the oldest-N window fetched from the DB
    // would be entirely resolved rows, and any genuinely-unsynced newer row
    // would never even be fetched, let alone returned — the batch query
    // would report zero unsynced interactions forever despite a real
    // backlog. Here the oldest 550 rows (more than the 500 limit) have
    // already synced successfully; 50 newer rows have never synced. The fix
    // must still return those 50.
    const resolvedRows: InteractionRow[] = [];
    const logRows: SyncLogRow[] = [];
    for (let i = 0; i < 550; i++) {
      const id = `resolved-${i}`;
      resolvedRows.push(makeRow(id, new Date(2026, 0, 1, 0, i).toISOString()));
      logRows.push({ contact_interaction_id: id, target: "interaction", success: true });
    }

    const unresolvedRows: InteractionRow[] = [];
    for (let i = 0; i < 50; i++) {
      unresolvedRows.push(makeRow(`unresolved-${i}`, new Date(2026, 6, 1, 0, i).toISOString()));
    }

    // Oldest-first, matching the .order("created_at", { ascending: true })
    // the real query applies.
    const candidateRows = [...resolvedRows, ...unresolvedRows];

    const result = selectUnsyncedInteractions(candidateRows, logRows);

    expect(result).toHaveLength(50);
    expect(result.every((entry) => entry.interaction.id.startsWith("unresolved-"))).toBe(true);
    expect(result.every((entry) => entry.needsInteractionSync)).toBe(true);
  });

  it("excludes rows with no successful attempt but a full log entirely of failures up to the attempts cap", () => {
    const rows = [makeRow("capped", "2026-01-01T00:00:00.000Z")];
    const logRows: SyncLogRow[] = Array.from({ length: 5 }, () => ({
      contact_interaction_id: "capped",
      target: "interaction",
      success: false,
    }));

    const result = selectUnsyncedInteractions(rows, logRows);

    expect(result).toEqual([]);
  });

  it("still returns an interaction under the attempts cap that has some failures but no success", () => {
    const rows = [makeRow("retryable", "2026-01-01T00:00:00.000Z")];
    const logRows: SyncLogRow[] = Array.from({ length: 4 }, () => ({
      contact_interaction_id: "retryable",
      target: "interaction",
      success: false,
    }));

    const result = selectUnsyncedInteractions(rows, logRows);

    expect(result).toHaveLength(1);
    expect(result[0].needsInteractionSync).toBe(true);
  });

  it("returns an interaction whose interaction target succeeded but whose support_level target still needs syncing", () => {
    const rows = [
      makeRow("partially-synced", "2026-01-01T00:00:00.000Z", { support_level: "Strong supporter" }),
    ];
    const logRows: SyncLogRow[] = [
      { contact_interaction_id: "partially-synced", target: "interaction", success: true },
    ];

    const result = selectUnsyncedInteractions(rows, logRows);

    expect(result).toHaveLength(1);
    expect(result[0].needsInteractionSync).toBe(false);
    expect(result[0].needsSupportLevelSync).toBe(true);
  });

  it("excludes an interaction entirely once both its needed targets are resolved", () => {
    const rows = [
      makeRow("fully-synced", "2026-01-01T00:00:00.000Z", { support_level: "Strong supporter" }),
    ];
    const logRows: SyncLogRow[] = [
      { contact_interaction_id: "fully-synced", target: "interaction", success: true },
      { contact_interaction_id: "fully-synced", target: "support_level", success: true },
    ];

    const result = selectUnsyncedInteractions(rows, logRows);

    expect(result).toEqual([]);
  });

  it("caps the returned batch at UNSYNCED_INTERACTIONS_LIMIT even when more candidates are unsynced", () => {
    const rows: InteractionRow[] = [];
    for (let i = 0; i < UNSYNCED_INTERACTIONS_LIMIT + 25; i++) {
      rows.push(makeRow(`unsynced-${i}`, new Date(2026, 0, 1, 0, i).toISOString()));
    }

    const result = selectUnsyncedInteractions(rows, []);

    expect(result).toHaveLength(UNSYNCED_INTERACTIONS_LIMIT);
    // Oldest-first priority is preserved: the returned batch is the oldest
    // slice of the unsynced set, not an arbitrary subset.
    expect(result[0].interaction.id).toBe("unsynced-0");
    expect(result[result.length - 1].interaction.id).toBe(
      `unsynced-${UNSYNCED_INTERACTIONS_LIMIT - 1}`,
    );
  });

  it("maps campaign_id and custom_field_answers through to the interaction", () => {
    const row = makeRow("interaction-1", "2026-08-18T12:00:00.000Z", {
      campaign_id: "campaign-2",
      custom_field_answers: [{ fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true }],
    });

    const result = selectUnsyncedInteractions([row], []);

    expect(result[0].interaction.campaignId).toBe("campaign-2");
    expect(result[0].interaction.customFieldAnswers).toEqual([
      { fieldId: "petition", label: "Signed petition?", type: "checkbox", value: true },
    ]);
  });
});
