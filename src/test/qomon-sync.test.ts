import { describe, expect, it } from "vitest";
import { syncInteractionToQomon, type QomonSyncLogWriter, type TagCache } from "@/lib/qomon/sync";
import type {
  QomonClient,
  QomonLogInteractionInput,
  QomonSupportLevelTarget,
} from "@/lib/qomon/client";
import type { ContactInteraction } from "@/lib/contacts/domain";

const baseInteraction: ContactInteraction = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  contactId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  campaignId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  callId: null,
  volunteerName: "Jamie",
  outcome: "reached",
  notes: "Great chat",
  supportLevel: "Strong supporter",
  updateNeeded: false,
  updateNeededNotes: null,
  callbackRequested: false,
  callbackDays: [],
  callbackTimes: [],
  dataTeamNotes: null,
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
  attempts: Array<{ target: string; success: boolean; errorMessage: string | null }> = [];
  async recordAttempt(input: {
    target: string;
    success: boolean;
    errorMessage: string | null;
  }): Promise<void> {
    this.attempts.push({
      target: input.target,
      success: input.success,
      errorMessage: input.errorMessage,
    });
  }
}

class FakeQomonClient implements QomonClient {
  interactionLogged = false;
  supportLevelUpdated = false;
  failInteraction = false;
  loggedInput: QomonLogInteractionInput | null = null;

  async logInteraction(_qomonContactId: number, input: QomonLogInteractionInput): Promise<void> {
    if (this.failInteraction) throw new Error("boom");
    this.interactionLogged = true;
    this.loggedInput = input;
  }
  updatedSupportLevel: QomonSupportLevelTarget | null = null;
  async updateSupportLevel(_qomonContactId: number, target: QomonSupportLevelTarget): Promise<void> {
    this.supportLevelUpdated = true;
    this.updatedSupportLevel = target;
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
      { formId: 120157, value: "undecided" },
      log,
    );

    expect(tagCache.calls).toEqual(["contacted"]);
    expect(client.interactionLogged).toBe(true);
    expect(client.updatedSupportLevel).toEqual({ formId: 120157, value: "undecided" });
    expect(log.attempts).toEqual([
      { target: "interaction", success: true, errorMessage: null },
      { target: "support_level", success: true, errorMessage: null },
    ]);
  });

  it("adds a second tag and note when the contact is flagged for an update", async () => {
    const client = new FakeQomonClient();
    const tagCache = new FakeTagCache();

    await syncInteractionToQomon(
      { ...baseInteraction, updateNeeded: true, updateNeededNotes: "Wrong number" },
      999,
      { interaction: true, supportLevel: false },
      client,
      tagCache,
      null,
      new FakeLog(),
    );

    expect(tagCache.calls).toEqual(["contacted", "update needed"]);
    expect(client.loggedInput?.tagIds).toEqual([42, 42]);
    expect(client.loggedInput?.notes).toBe(
      "Great chat\n\nSupport level: Strong supporter\n\nUpdate needed: Wrong number",
    );
  });

  it("adds a callback tag and note with the requested days/times", async () => {
    const client = new FakeQomonClient();
    const tagCache = new FakeTagCache();

    await syncInteractionToQomon(
      {
        ...baseInteraction,
        callbackRequested: true,
        callbackDays: ["monday", "wednesday"],
        callbackTimes: ["morning"],
      },
      999,
      { interaction: true, supportLevel: false },
      client,
      tagCache,
      null,
      new FakeLog(),
    );

    expect(tagCache.calls).toEqual(["contacted", "callback requested"]);
    expect(client.loggedInput?.tagIds).toEqual([42, 42]);
    expect(client.loggedInput?.notes).toBe(
      "Great chat\n\nSupport level: Strong supporter\n\nCallback requested: Mon, Wed mornings",
    );
  });

  it("notes the callback as 'any time' when requested with no days/times picked", async () => {
    const client = new FakeQomonClient();

    await syncInteractionToQomon(
      { ...baseInteraction, callbackRequested: true },
      999,
      { interaction: true, supportLevel: false },
      client,
      new FakeTagCache(),
      null,
      new FakeLog(),
    );

    expect(client.loggedInput?.notes).toBe(
      "Great chat\n\nSupport level: Strong supporter\n\nCallback requested: any time",
    );
  });

  it("does not add the callback tag or note when the flag isn't set", async () => {
    const client = new FakeQomonClient();
    const tagCache = new FakeTagCache();

    await syncInteractionToQomon(
      { ...baseInteraction, callbackDays: ["monday"], callbackTimes: ["morning"] },
      999,
      { interaction: true, supportLevel: false },
      client,
      tagCache,
      null,
      new FakeLog(),
    );

    expect(tagCache.calls).toEqual(["contacted"]);
    expect(client.loggedInput?.notes).toBe("Great chat\n\nSupport level: Strong supporter");
  });

  it("does not add the update-needed tag or note when the flag isn't set", async () => {
    const client = new FakeQomonClient();
    const tagCache = new FakeTagCache();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: false },
      client,
      tagCache,
      null,
      new FakeLog(),
    );

    expect(tagCache.calls).toEqual(["contacted"]);
    expect(client.loggedInput?.tagIds).toEqual([42]);
  });

  it("appends the assessed support level to the interaction notes sent to Qomon", async () => {
    const client = new FakeQomonClient();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: true, supportLevel: false },
      client,
      new FakeTagCache(),
      null,
      new FakeLog(),
    );

    expect(client.loggedInput?.notes).toBe("Great chat\n\nSupport level: Strong supporter");
  });

  it("omits the support level line when none was assessed", async () => {
    const client = new FakeQomonClient();

    await syncInteractionToQomon(
      { ...baseInteraction, supportLevel: null },
      999,
      { interaction: true, supportLevel: false },
      client,
      new FakeTagCache(),
      null,
      new FakeLog(),
    );

    expect(client.loggedInput?.notes).toBe("Great chat");
  });

  it("still notes the support level even with no free-text notes", async () => {
    const client = new FakeQomonClient();

    await syncInteractionToQomon(
      { ...baseInteraction, notes: null },
      999,
      { interaction: true, supportLevel: false },
      client,
      new FakeTagCache(),
      null,
      new FakeLog(),
    );

    expect(client.loggedInput?.notes).toBe("Support level: Strong supporter");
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
      { formId: 120157, value: "undecided" },
      log,
    );

    expect(client.supportLevelUpdated).toBe(false);
    expect(log.attempts).toEqual([{ target: "interaction", success: true, errorMessage: null }]);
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

    expect(log.attempts).toEqual([{ target: "interaction", success: false, errorMessage: "boom" }]);
  });

  it("never calls updateSupportLevel when no form value is resolved, even if requested", async () => {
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
  });

  it("records a failed support_level attempt (not silence) when no form value is resolved for a requested support-level sync", async () => {
    // Regression test for Task 12 review Finding 1: an unresolved
    // support-level label used to produce no Qomon API call AND no log
    // row at all, so the failure was invisible in qomon_sync_log and the
    // interaction stayed "unsynced" forever with zero explanation.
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
    expect(log.attempts).toEqual([
      {
        target: "support_level",
        success: false,
        errorMessage: 'No Qomon form value for support level "Strong supporter"',
      },
    ]);
  });

  it("does not record a support_level attempt when the target is not requested, even without an option id", async () => {
    const client = new FakeQomonClient();
    const log = new FakeLog();

    await syncInteractionToQomon(
      baseInteraction,
      999,
      { interaction: false, supportLevel: false },
      client,
      new FakeTagCache(),
      null,
      log,
    );

    expect(log.attempts).toEqual([]);
  });
});
