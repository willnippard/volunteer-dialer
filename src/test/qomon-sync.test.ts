import { describe, expect, it } from "vitest";
import { syncInteractionToQomon, type QomonSyncLogWriter, type TagCache } from "@/lib/qomon/sync";
import type { QomonClient } from "@/lib/qomon/client";
import type { ContactInteraction } from "@/lib/contacts/domain";

const baseInteraction: ContactInteraction = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  contactId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  callId: null,
  volunteerName: "Jamie",
  outcome: "reached",
  notes: "Great chat",
  supportLevel: "Strong supporter",
  createdAt: "2026-08-18T12:00:00.000Z",
};

class FakeTagCache implements TagCache {
  calls: string[] = [];
  async getTagId(label: string): Promise<number> {
    this.calls.push(label);
    return 42;
  }
}

class FakeLog implements QomonSyncLogWriter {
  attempts: Array<{ target: string; success: boolean }> = [];
  async recordAttempt(input: { target: string; success: boolean }): Promise<void> {
    this.attempts.push({ target: input.target, success: input.success });
  }
}

class FakeQomonClient implements QomonClient {
  interactionLogged = false;
  supportLevelUpdated = false;
  failInteraction = false;

  async logInteraction(): Promise<void> {
    if (this.failInteraction) throw new Error("boom");
    this.interactionLogged = true;
  }
  async updateSupportLevel(): Promise<void> {
    this.supportLevelUpdated = true;
  }
  async listSupportLevels() {
    return [];
  }
  async findOrCreateTag() {
    return { id: 1 };
  }
}

describe("syncInteractionToQomon", () => {
  it("logs the interaction and updates support level when both targets are requested", async () => {
    const client = new FakeQomonClient();
    const tagCache = new FakeTagCache();
    const log = new FakeLog();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: true },
      client,
      tagCache,
      7,
      log,
    );

    expect(tagCache.calls).toEqual(["contacted"]);
    expect(client.interactionLogged).toBe(true);
    expect(client.supportLevelUpdated).toBe(true);
    expect(log.attempts).toEqual([
      { target: "interaction", success: true },
      { target: "support_level", success: true },
    ]);
  });

  it("skips the support level call when its target is not requested", async () => {
    const client = new FakeQomonClient();
    const log = new FakeLog();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: false },
      client,
      new FakeTagCache(),
      7,
      log,
    );

    expect(client.supportLevelUpdated).toBe(false);
    expect(log.attempts).toEqual([{ target: "interaction", success: true }]);
  });

  it("records a failed attempt without throwing when Qomon rejects the interaction", async () => {
    const client = new FakeQomonClient();
    client.failInteraction = true;
    const log = new FakeLog();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: false },
      client,
      new FakeTagCache(),
      null,
      log,
    );

    expect(log.attempts).toEqual([{ target: "interaction", success: false }]);
  });

  it("never calls updateSupportLevel when no option id is resolved, even if requested", async () => {
    const client = new FakeQomonClient();
    const log = new FakeLog();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: false, supportLevel: true },
      client,
      new FakeTagCache(),
      null,
      log,
    );

    expect(client.supportLevelUpdated).toBe(false);
    expect(log.attempts).toEqual([]);
  });
});
