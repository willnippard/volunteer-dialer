import { beforeEach, describe, expect, it, vi } from "vitest";

const from = vi.fn();

vi.mock("@/lib/supabase/admin", () => ({
  createAdminSupabaseClient: () => ({ from }),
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

    const repository = new SupabaseQomonSyncRepository(qomonClient);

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

    const repository = new SupabaseQomonSyncRepository(qomonClient);
    await repository.campaignSyncsToQomon("contact-1");

    expect(selected.campaigns).toBe("sync_to_qomon");
  });

  it("reports an ordinary campaign as syncing", async () => {
    mockLookup({ rows: [{ campaign_id: "campaign-real" }] }, { rows: [{ sync_to_qomon: true }] });

    const repository = new SupabaseQomonSyncRepository(qomonClient);

    expect(await repository.campaignSyncsToQomon("contact-1")).toBe(true);
  });

  // The fail-safe direction matters and it is deliberately asymmetric.
  // Answering "false" on missing data would silently discard a real
  // interaction with nothing logged anywhere; answering "true" sends it on to
  // the caller's existing "no qomon contact id" branch, which logs. A visible
  // failed sync beats an invisible lost one.
  it("treats a contact that has gone missing as syncing", async () => {
    mockLookup({ rows: [] }, { rows: [] });

    const repository = new SupabaseQomonSyncRepository(qomonClient);

    expect(await repository.campaignSyncsToQomon("contact-gone")).toBe(true);
  });

  it("treats a missing campaign row as syncing", async () => {
    mockLookup({ rows: [{ campaign_id: "campaign-gone" }] }, { rows: [] });

    const repository = new SupabaseQomonSyncRepository(qomonClient);

    expect(await repository.campaignSyncsToQomon("contact-1")).toBe(true);
  });

  it("throws when the campaign lookup fails", async () => {
    mockLookup(
      { rows: [{ campaign_id: "campaign-demo" }] },
      { rows: null, error: new Error("boom") },
    );

    const repository = new SupabaseQomonSyncRepository(qomonClient);

    await expect(repository.campaignSyncsToQomon("contact-1")).rejects.toThrow("boom");
  });
});

describe("SupabaseQomonSyncRepository.listUnsyncedInteractions", () => {
  // Records the filters applied to the contact_interactions query so the
  // exclusion can be asserted, and serves the campaigns/qomon_sync_log
  // lookups the method makes around it.
  function mockPool(nonSyncingCampaignIds: string[]) {
    const filters: Array<[string, string, unknown]> = [];

    from.mockImplementation((table: string) => {
      if (table === "campaigns") {
        return {
          select: () => ({
            eq: (column: string, value: unknown) => {
              filters.push(["campaigns.eq", column, value]);
              return Promise.resolve({
                data: nonSyncingCampaignIds.map((id) => ({ id })),
                error: null,
              });
            },
          }),
        };
      }
      if (table === "qomon_sync_log") {
        return { select: () => ({ in: () => Promise.resolve({ data: [], error: null }) }) };
      }
      // contact_interactions
      const transform = {
        order: () => transform,
        limit: () => Promise.resolve({ data: [], error: null }),
      };
      const filter = {
        ...transform,
        not: (column: string, operator: string, value: unknown) => {
          filters.push([`not.${operator}`, column, value]);
          return filter;
        },
      };
      return { select: () => filter };
    });

    return filters;
  }

  // Without this exclusion an opted-out interaction is never synced (correct)
  // but also never reaches MAX_SYNC_ATTEMPTS_PER_TARGET, because it is skipped
  // before any attempt is logged. contact_interactions is append-only and the
  // candidate pool is the oldest CANDIDATE_POOL_LIMIT rows, so those rows
  // would accumulate permanently at the front of the pool and eventually
  // crowd out real interactions waiting to sync.
  it("excludes interactions from campaigns that have opted out", async () => {
    const filters = mockPool(["campaign-demo-a", "campaign-demo-b"]);

    const repository = new SupabaseQomonSyncRepository(qomonClient);
    await repository.listUnsyncedInteractions();

    expect(filters).toContainEqual(["campaigns.eq", "sync_to_qomon", false]);
    expect(filters).toContainEqual([
      "not.in",
      "campaign_id",
      '("campaign-demo-a","campaign-demo-b")',
    ]);
  });

  // `not.in.()` with an empty list is not valid PostgREST, and applying any
  // campaign_id filter at all would be a behaviour change for every
  // deployment where every campaign syncs.
  it("applies no campaign filter when every campaign syncs", async () => {
    const filters = mockPool([]);

    const repository = new SupabaseQomonSyncRepository(qomonClient);
    await repository.listUnsyncedInteractions();

    expect(filters.some(([kind]) => kind.startsWith("not."))).toBe(false);
  });

  // The sync-log lookup filters by every interaction id in the pool, and
  // PostgREST carries `in` filters in the URL. With a full pool that URL runs
  // to ~38KB and the request is rejected outright, failing the whole retry
  // run -- so the ids have to go in batches small enough to stay well under
  // URL limits, and every batch's log rows have to count.
  it("looks up sync history in URL-safe batches that together cover the pool", async () => {
    const poolRows = Array.from({ length: 1000 }, (_, i) => ({
      id: `interaction-${i}`,
      contact_id: "contact-1",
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
      created_at: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString(),
    }));
    const lookups: string[][] = [];

    from.mockImplementation((table: string) => {
      if (table === "campaigns") {
        return { select: () => ({ eq: () => Promise.resolve({ data: [], error: null }) }) };
      }
      if (table === "qomon_sync_log") {
        return {
          select: () => ({
            in: (_column: string, ids: string[]) => {
              lookups.push(ids);
              // Everything except the very last interaction has already synced.
              const data = ids
                .filter((id) => id !== "interaction-999")
                .map((id) => ({ contact_interaction_id: id, target: "interaction", success: true }));
              return Promise.resolve({ data, error: null });
            },
          }),
        };
      }
      const transform = {
        order: () => transform,
        limit: () => Promise.resolve({ data: poolRows, error: null }),
      };
      return { select: () => transform };
    });

    const repository = new SupabaseQomonSyncRepository(qomonClient);
    const pending = await repository.listUnsyncedInteractions();

    expect(Math.max(...lookups.map((ids) => ids.length))).toBeLessThanOrEqual(200);
    expect(lookups.flat().sort()).toEqual(poolRows.map((row) => row.id).sort());
    expect(pending.map((entry) => entry.interaction.id)).toEqual(["interaction-999"]);
  });
});
