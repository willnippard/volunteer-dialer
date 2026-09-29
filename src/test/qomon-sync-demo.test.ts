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

// A demo campaign's calls are practice. Two paths push an interaction to
// Qomon -- the interactions route's after() block and the retry cron -- and
// both go through SupabaseQomonSyncRepository, which is why the exclusion
// lives there rather than in either caller.
describe("SupabaseQomonSyncRepository.isDemoCampaignContact", () => {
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

  it("reports a contact in a demo campaign", async () => {
    mockLookup({ rows: [{ campaign_id: "campaign-demo" }] }, { rows: [{ is_demo: true }] });

    const repository = new SupabaseQomonSyncRepository(qomonClient);

    expect(await repository.isDemoCampaignContact("contact-1")).toBe(true);
  });

  it("reports a contact in an ordinary campaign", async () => {
    mockLookup({ rows: [{ campaign_id: "campaign-real" }] }, { rows: [{ is_demo: false }] });

    const repository = new SupabaseQomonSyncRepository(qomonClient);

    expect(await repository.isDemoCampaignContact("contact-1")).toBe(false);
  });

  // A contact that has been deleted mid-sync must not be treated as a demo
  // contact: that would silently drop a real interaction instead of letting
  // the caller's existing "no qomon contact id" path report it.
  it("reports a missing contact as not a demo contact", async () => {
    mockLookup({ rows: [] }, { rows: [] });

    const repository = new SupabaseQomonSyncRepository(qomonClient);

    expect(await repository.isDemoCampaignContact("contact-gone")).toBe(false);
  });

  it("throws when the campaign lookup fails", async () => {
    mockLookup({ rows: [{ campaign_id: "campaign-demo" }] }, { rows: null, error: new Error("boom") });

    const repository = new SupabaseQomonSyncRepository(qomonClient);

    await expect(repository.isDemoCampaignContact("contact-1")).rejects.toThrow("boom");
  });
});

describe("SupabaseQomonSyncRepository.listUnsyncedInteractions", () => {
  // Records the filters applied to the contact_interactions query so the
  // exclusion can be asserted, and serves the campaigns/qomon_sync_log
  // lookups the method makes around it.
  function mockPool(demoCampaignIds: string[]) {
    const filters: Array<[string, string, unknown]> = [];

    from.mockImplementation((table: string) => {
      if (table === "campaigns") {
        return {
          select: () => ({
            eq: (column: string, value: unknown) => {
              filters.push(["campaigns.eq", column, value]);
              return Promise.resolve({
                data: demoCampaignIds.map((id) => ({ id })),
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

  // Without this exclusion a demo interaction is never synced (correct) but
  // also never reaches MAX_SYNC_ATTEMPTS_PER_TARGET, because it is skipped
  // before any attempt is logged. contact_interactions is append-only and the
  // candidate pool is the oldest CANDIDATE_POOL_LIMIT rows, so demo rows would
  // accumulate permanently at the front of that pool and eventually crowd out
  // real interactions waiting to sync.
  it("excludes interactions belonging to demo campaigns from the candidate pool", async () => {
    const filters = mockPool(["campaign-demo-a", "campaign-demo-b"]);

    const repository = new SupabaseQomonSyncRepository(qomonClient);
    await repository.listUnsyncedInteractions();

    expect(filters).toContainEqual(["campaigns.eq", "is_demo", true]);
    expect(filters).toContainEqual([
      "not.in",
      "campaign_id",
      '("campaign-demo-a","campaign-demo-b")',
    ]);
  });

  // `not.in.()` with an empty list is not valid PostgREST, and applying any
  // campaign_id filter at all would be a behaviour change for every
  // deployment that has no demo campaign.
  it("applies no campaign filter when there are no demo campaigns", async () => {
    const filters = mockPool([]);

    const repository = new SupabaseQomonSyncRepository(qomonClient);
    await repository.listUnsyncedInteractions();

    expect(filters.some(([kind]) => kind.startsWith("not."))).toBe(false);
  });
});
