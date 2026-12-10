import { describe, expect, it } from "vitest";
import type { CampaignVoicemail } from "@/phonebank/lib/campaigns/voicemail-rules";
import {
  createVoicemail,
  deleteVoicemail,
  updateVoicemailCondition,
  VoicemailServiceError,
  type CampaignVoicemailRepository,
} from "@/phonebank/lib/campaigns/voicemail-service";

const campaignId = "11111111-1111-4111-8111-111111111111";

class MemoryRepository implements CampaignVoicemailRepository {
  rows: CampaignVoicemail[] = [];
  removed: string[] = [];
  conditions: Array<{ id: string } & Pick<
    CampaignVoicemail,
    "matchField" | "matchOperator" | "matchValues"
  >> = [];

  async listByCampaign(id: string) {
    return this.rows.filter((row) => row.campaignId === id).sort((a, b) => a.position - b.position);
  }
  async findById(id: string) {
    return this.rows.find((row) => row.id === id) || null;
  }
  async create(input: Omit<CampaignVoicemail, "id">) {
    const id = `vm-${this.rows.length + 1}`;
    const row = { ...input, id, objectPath: input.objectPath || `${input.campaignId}/${id}.mp3` };
    this.rows.push(row);
    return row;
  }
  async updateCondition(
    id: string,
    condition: Pick<CampaignVoicemail, "matchField" | "matchOperator" | "matchValues">,
  ) {
    this.conditions.push({ id, ...condition });
  }
  async updateLabel() {}
  async remove(id: string) {
    this.removed.push(id);
    this.rows = this.rows.filter((row) => row.id !== id);
  }
  async move() {}
  async nextPosition(id: string) {
    const rows = this.rows.filter((row) => row.campaignId === id);
    return rows.length ? Math.max(...rows.map((row) => row.position)) + 1 : 0;
  }
  async listFieldValues() {
    return ["Current (Voting)", "Expired (Non-Voting)"];
  }
}

function defaultRow(): CampaignVoicemail {
  return {
    id: "vm-default",
    campaignId,
    label: "Default",
    objectPath: `${campaignId}.mp3`,
    position: 0,
    matchField: null,
    matchOperator: null,
    matchValues: null,
  };
}

describe("createVoicemail", () => {
  it("rejects a second default for the same campaign", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow());

    await expect(
      createVoicemail(
        { campaignId, label: "Another default", matchField: null, matchOperator: null, matchValues: null },
        repository,
      ),
    ).rejects.toMatchObject({ code: "DEFAULT_EXISTS" });
  });

  it("rejects a rule with no values", async () => {
    const repository = new MemoryRepository();

    await expect(
      createVoicemail(
        { campaignId, label: "Members", matchField: "member_status", matchOperator: "in", matchValues: [] },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONDITION" });
  });

  it("appends a conditional recording after the existing rows", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow());

    const created = await createVoicemail(
      {
        campaignId,
        label: "Members",
        matchField: "member_status",
        matchOperator: "in",
        matchValues: ["Current (Voting)"],
      },
      repository,
    );

    expect(created.position).toBe(1);
    expect(created.objectPath).toBe(`${campaignId}/${created.id}.mp3`);
  });

  it("refuses a conditional recording when the campaign has no default", async () => {
    const repository = new MemoryRepository();

    await expect(
      createVoicemail(
        {
          campaignId,
          label: "Members",
          matchField: "member_status",
          matchOperator: "in",
          matchValues: ["Current (Voting)"],
        },
        repository,
      ),
    ).rejects.toMatchObject({ code: "DEFAULT_REQUIRED" });
  });

  it("still creates the default on an empty campaign", async () => {
    const repository = new MemoryRepository();

    const created = await createVoicemail(
      { campaignId, label: "Default", matchField: null, matchOperator: null, matchValues: null },
      repository,
    );

    expect(created.position).toBe(0);
    expect(created.matchField).toBeNull();
  });
});

describe("deleteVoicemail", () => {
  it("refuses to delete the default while a conditional recording exists", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow(), {
      ...defaultRow(),
      id: "vm-1",
      position: 1,
      matchField: "member_status",
      matchOperator: "in",
      matchValues: ["Current (Voting)"],
    });

    await expect(deleteVoicemail("vm-default", repository)).rejects.toMatchObject({
      code: "DEFAULT_REQUIRED",
    });
  });

  it("allows deleting the default when it is the last recording", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow());

    const deleted = await deleteVoicemail("vm-default", repository);

    expect(repository.removed).toEqual(["vm-default"]);
    expect(deleted).toEqual(defaultRow());
  });

  it("throws when the recording does not exist", async () => {
    const repository = new MemoryRepository();
    await expect(deleteVoicemail("missing", repository)).rejects.toBeInstanceOf(VoicemailServiceError);
  });
});

describe("updateVoicemailCondition", () => {
  function ruleRow(): CampaignVoicemail {
    return {
      id: "vm-1",
      campaignId,
      label: "Members",
      objectPath: `${campaignId}/vm-1.mp3`,
      position: 1,
      matchField: "member_status",
      matchOperator: "in",
      matchValues: ["Current (Voting)"],
    };
  }

  it("narrows an existing rule in place", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow(), ruleRow());

    await updateVoicemailCondition(
      "vm-1",
      {
        matchField: "member_status",
        matchOperator: "not_in",
        matchValues: ["Expired (Non-Voting)"],
      },
      repository,
    );

    expect(repository.conditions).toEqual([
      {
        id: "vm-1",
        matchField: "member_status",
        matchOperator: "not_in",
        matchValues: ["Expired (Non-Voting)"],
      },
    ]);
  });

  it("refuses to turn a rule into a second default", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow(), ruleRow());

    await expect(
      updateVoicemailCondition(
        "vm-1",
        { matchField: null, matchOperator: null, matchValues: null },
        repository,
      ),
    ).rejects.toMatchObject({ code: "DEFAULT_EXISTS" });
  });

  it("refuses to turn the only default into a rule while others exist", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow(), ruleRow());

    await expect(
      updateVoicemailCondition(
        "vm-default",
        { matchField: "tags", matchOperator: "in", matchValues: ["youth"] },
        repository,
      ),
    ).rejects.toMatchObject({ code: "DEFAULT_REQUIRED" });
  });

  it("refuses to turn the sole default into a rule with no siblings present", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow());

    await expect(
      updateVoicemailCondition(
        "vm-default",
        { matchField: "tags", matchOperator: "in", matchValues: ["youth"] },
        repository,
      ),
    ).rejects.toMatchObject({ code: "DEFAULT_REQUIRED" });
  });

  it("rejects a rule with no values", async () => {
    const repository = new MemoryRepository();
    repository.rows.push(defaultRow(), ruleRow());

    await expect(
      updateVoicemailCondition(
        "vm-1",
        { matchField: "member_status", matchOperator: "in", matchValues: [] },
        repository,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CONDITION" });
  });
});
