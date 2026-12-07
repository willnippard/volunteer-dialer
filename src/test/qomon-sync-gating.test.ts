import { beforeEach, describe, expect, it, vi } from "vitest";

const from = vi.fn();
const rpc = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ from, rpc }),
}));

// Imported after the mock is registered so the class's module-level
// createAdminSupabaseClient() call picks up the mocked client.
const { SupabaseQomonSyncRepository } = await import("@/lib/qomon/supabase-sync-repository");

const qomonClient = {} as never;

beforeEach(() => {
  vi.clearAllMocks();
});

interface TableStub {
  rows: unknown[] | null;
  error?: Error | null;
}

// A campaign can opt out of Qomon (campaigns.sync_to_qomon = false) so that
// practice calls never reach the real CRM. Two paths push an interaction to
// Qomon -- the interactions route's after() block and the retry cron -- and
// both go through SupabaseQomonSyncRepository, which is why the decision lives
// there rather than in either caller.
describe("SupabaseQomonSyncRepository.campaignSyncsToQomon", () => {
  function mockLookup(contact: TableStub, campaign: TableStub) {
    from.mockImplementation((table: string) => {
      const stub = table === "contacts" ? contact : campaign;
      const maybeSingle = vi.fn().mockResolvedValue({
        data: Array.isArray(stub.rows) ? (stub.rows[0] ?? null) : null,
        error: stub.error ?? null,
      });
      return { select: () => ({ eq: () => ({ maybeSingle }) }) };
    });
  }

  it("reports a campaign that has opted out", async () => {
    mockLookup({ rows: [{ campaign_id: "campaign-demo" }] }, { rows: [{ sync_to_qomon: false }] });

    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");

    expect(await repository.campaignSyncsToQomon("contact-1")).toBe(false);
  });

  // The stubs above hand back whatever row they are given regardless of the
  // columns asked for, so they can't catch the query selecting a column that
  // no longer exists -- which in production fails every lookup, and with it
  // every background sync, with nothing written to qomon_sync_log.
  it("asks the campaigns table for the sync_to_qomon column", async () => {
    const selected: Record<string, string> = {};
    from.mockImplementation((table: string) => ({
      select: (columns: string) => {
        selected[table] = columns;
        const row = table === "contacts" ? { campaign_id: "campaign-real" } : { sync_to_qomon: true };
        return { eq: () => ({ maybeSingle: vi.fn().mockResolvedValue({ data: row, error: null }) }) };
      },
    }));

    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");
    await repository.campaignSyncsToQomon("contact-1");

    expect(selected.campaigns).toBe("sync_to_qomon");
  });

  it("reports an ordinary campaign as syncing", async () => {
    mockLookup({ rows: [{ campaign_id: "campaign-real" }] }, { rows: [{ sync_to_qomon: true }] });

    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");

    expect(await repository.campaignSyncsToQomon("contact-1")).toBe(true);
  });

  // The fail-safe direction matters and it is deliberately asymmetric.
  // Answering "false" on missing data would silently discard a real
  // interaction with nothing logged anywhere; answering "true" sends it on to
  // the caller's existing "no qomon contact id" branch, which logs. A visible
  // failed sync beats an invisible lost one.
  it("treats a contact that has gone missing as syncing", async () => {
    mockLookup({ rows: [] }, { rows: [] });

    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");

    expect(await repository.campaignSyncsToQomon("contact-gone")).toBe(true);
  });

  it("treats a missing campaign row as syncing", async () => {
    mockLookup({ rows: [{ campaign_id: "campaign-gone" }] }, { rows: [] });

    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");

    expect(await repository.campaignSyncsToQomon("contact-1")).toBe(true);
  });

  it("throws when the campaign lookup fails", async () => {
    mockLookup(
      { rows: [{ campaign_id: "campaign-demo" }] },
      { rows: null, error: new Error("boom") },
    );

    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");

    await expect(repository.campaignSyncsToQomon("contact-1")).rejects.toThrow("boom");
  });
});

describe("SupabaseQomonSyncRepository.listUnsyncedInteractions", () => {
  function interactionRow(id: string) {
    return {
      id,
      contact_id: "contact-1",
      call_id: null,
      volunteer_name: "Jamie",
      outcome: "reached",
      notes: null,
      support_level: "Undecided",
      update_needed: false,
      update_needed_notes: null,
      callback_requested: false,
      callback_days: [],
      callback_times: [],
      data_team_notes: null,
      created_at: "2026-11-20T00:00:00.000Z",
    };
  }

  // Serves contact_interactions lookups by id and records each batch.
  function mockInteractionLookups() {
    const lookups: string[][] = [];
    from.mockImplementation(() => ({
      select: () => ({
        in: (_column: string, ids: string[]) => {
          lookups.push(ids);
          return Promise.resolve({ data: ids.map(interactionRow), error: null });
        },
      }),
    }));
    return lookups;
  }

  // The database decides what needs syncing. Reading a fixed window of the
  // oldest interactions in the app instead is what stranded everything newer
  // than the 1000th in production.
  it("asks the database for the organization's unsynced interactions with the batch size and attempt cap", async () => {
    rpc.mockResolvedValue({ data: [], error: null });
    mockInteractionLookups();

    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");
    expect(await repository.listUnsyncedInteractions()).toEqual([]);

    expect(rpc).toHaveBeenCalledWith("qomon_unsynced_interactions", {
      p_org_id: "org-1",
      p_limit: 500,
      p_max_attempts: 5,
    });
    expect(from).not.toHaveBeenCalled();
  });

  it("returns each interaction with the targets the database says it needs, oldest first", async () => {
    rpc.mockResolvedValue({
      data: [
        { contact_interaction_id: "older", needs_interaction: false, needs_support_level: true },
        { contact_interaction_id: "newer", needs_interaction: true, needs_support_level: false },
      ],
      error: null,
    });
    mockInteractionLookups();

    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");
    const result = await repository.listUnsyncedInteractions();

    expect(
      result.map((entry) => [entry.interaction.id, entry.needsInteractionSync, entry.needsSupportLevelSync]),
    ).toEqual([
      ["older", false, true],
      ["newer", true, false],
    ]);
  });

  // PostgREST carries `in` filters in the URL, so a full batch of 500 ids has
  // to be split to stay well under URL limits, and every batch has to count.
  it("loads the interactions in URL-safe batches that together cover every id", async () => {
    const ids = Array.from({ length: 500 }, (_, i) => `interaction-${i}`);
    rpc.mockResolvedValue({
      data: ids.map((id) => ({
        contact_interaction_id: id,
        needs_interaction: true,
        needs_support_level: false,
      })),
      error: null,
    });
    const lookups = mockInteractionLookups();

    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");
    const result = await repository.listUnsyncedInteractions();

    expect(lookups.length).toBeGreaterThan(1);
    expect(Math.max(...lookups.map((batch) => batch.length))).toBeLessThanOrEqual(200);
    expect(lookups.flat()).toEqual(ids);
    expect(result).toHaveLength(500);
  });

  it("throws when the database lookup fails, so the run reports the error", async () => {
    rpc.mockResolvedValue({ data: null, error: new Error("boom") });

    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");
    await expect(repository.listUnsyncedInteractions()).rejects.toThrow("boom");
  });
});

// Each organization's Qomon account has its own tags and support levels, so
// the caches are read and written per organization -- org A must never reuse
// a tag id or support-level value that belongs to org B's account.
describe("SupabaseQomonSyncRepository organization scoping", () => {
  function recordingTable(result: unknown) {
    const calls: Array<[string, ...unknown[]]> = [];
    const chain: Record<string, unknown> = {};
    for (const method of ["select", "eq", "not", "update", "upsert", "insert"]) {
      chain[method] = (...args: unknown[]) => {
        calls.push([method, ...args]);
        return chain;
      };
    }
    chain.maybeSingle = async () => ({ data: result, error: null });
    chain.then = (resolve: (value: unknown) => void) => resolve({ data: null, error: null });
    return { chain, calls };
  }

  it("looks up a cached tag within the organization", async () => {
    const table = recordingTable({ qomon_tag_id: 7 });
    from.mockReturnValue(table.chain);
    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");

    expect(await repository.getTagId("contacted")).toBe(7);
    expect(table.calls).toContainEqual(["eq", "org_id", "org-1"]);
  });

  it("caches a newly created tag against the organization", async () => {
    const table = recordingTable(null);
    from.mockReturnValue(table.chain);
    const client = { findOrCreateTag: async () => ({ id: 9 }) } as never;
    const repository = new SupabaseQomonSyncRepository(client, "org-1");

    expect(await repository.getTagId("contacted")).toBe(9);
    expect(table.calls).toContainEqual([
      "upsert",
      { org_id: "org-1", label: "contacted", qomon_tag_id: 9 },
      { onConflict: "org_id,label" },
    ]);
  });

  it("reads a support level's form value within the organization", async () => {
    const table = recordingTable({ qomon_form_id: 120157, qomon_value: "undecided" });
    from.mockReturnValue(table.chain);
    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");

    expect(await repository.getSupportLevelTarget("Undecided")).toEqual({ formId: 120157, value: "undecided" });
    expect(table.calls).toContainEqual(["eq", "org_id", "org-1"]);
  });

  it("refreshes and retires support levels only within the organization", async () => {
    const table = recordingTable(null);
    from.mockReturnValue(table.chain);
    const repository = new SupabaseQomonSyncRepository(qomonClient, "org-1");

    await repository.refreshSupportLevels([{ id: 1, label: "Convinced", formId: 5, value: "convinced" }]);

    expect(table.calls).toContainEqual([
      "upsert",
      expect.objectContaining({ org_id: "org-1", qomon_option_id: 1 }),
      { onConflict: "org_id,qomon_option_id" },
    ]);
    // Retiring levels no longer offered touches this organization's rows only.
    const updateIndex = table.calls.findIndex(([method]) => method === "update");
    expect(table.calls.slice(updateIndex)).toContainEqual(["eq", "org_id", "org-1"]);
  });
});
