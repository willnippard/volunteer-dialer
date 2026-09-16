import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken } from "@/lib/auth/session";

const resolveAdminActor = vi.fn();
const getManagedCampaign = vi.fn();
const createVoicemail = vi.fn();
const deleteVoicemail = vi.fn();
const updateVoicemailCondition = vi.fn();
const uploadVoicemailObject = vi.fn();
const deleteVoicemailObject = vi.fn();
const move = vi.fn();
const findById = vi.fn();
const updateLabel = vi.fn();

vi.mock("@/lib/auth/admins", () => ({ resolveAdminActor }));
vi.mock("@/lib/campaigns/supabase-repository", () => ({ SupabaseCampaignRepository: class {} }));
vi.mock("@/lib/campaigns/service", () => ({
  getManagedCampaign,
  CampaignServiceError: class CampaignServiceError extends Error {
    constructor(
      public readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("@/lib/campaigns/voicemail-service", () => ({
  createVoicemail,
  deleteVoicemail,
  updateVoicemailCondition,
  VoicemailServiceError: class VoicemailServiceError extends Error {
    constructor(
      public readonly code: string,
      message: string,
    ) {
      super(message);
    }
  },
}));
vi.mock("@/lib/campaigns/voicemail-repository", () => ({
  SupabaseCampaignVoicemailRepository: class {
    move = move;
    findById = findById;
    updateLabel = updateLabel;
  },
}));
vi.mock("@/lib/campaigns/voicemail", () => ({ uploadVoicemailObject, deleteVoicemailObject }));

let sessionCookieValue: string | undefined;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "dialer_session" && sessionCookieValue ? { value: sessionCookieValue } : undefined,
  }),
}));

const { POST: createRoute } = await import("@/app/api/admin/campaigns/[id]/voicemails/route");
const { DELETE: deleteRoute, PATCH: patchRoute } = await import(
  "@/app/api/admin/campaigns/[id]/voicemails/[voicemailId]/route"
);
const { POST: moveRoute } = await import(
  "@/app/api/admin/campaigns/[id]/voicemails/[voicemailId]/move/route"
);

const campaignId = "11111111-1111-4111-8111-111111111111";
const actor = { id: "admin-1", name: "Will", isSuperAdmin: true };

function multipart(fields: Record<string, string>, withFile = true) {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) body.set(key, value);
  if (withFile) body.set("file", new File([new Uint8Array([1, 2, 3])], "vm.mp3", { type: "audio/mpeg" }));
  return new Request(`http://localhost/api/admin/campaigns/${campaignId}/voicemails`, {
    method: "POST",
    body,
  });
}

describe("admin voicemail routes", () => {
  beforeEach(() => {
    // requireAdminSession() runs for real here (only next/headers is
    // mocked), so it needs a real AUTH_SESSION_SECRET rather than relying on
    // a developer's shell having .env.local sourced.
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
    sessionCookieValue = createSessionToken(actor.name, "admin", null).token;
    resolveAdminActor.mockResolvedValue(actor);
    getManagedCampaign.mockResolvedValue({ id: campaignId });
    createVoicemail.mockResolvedValue({
      id: "vm-1",
      campaignId,
      objectPath: `${campaignId}/vm-1.mp3`,
    });
    deleteVoicemail.mockResolvedValue({ id: "vm-1", objectPath: `${campaignId}/vm-1.mp3` });
    updateLabel.mockResolvedValue(undefined);
    findById.mockResolvedValue({
      id: "vm-1",
      campaignId,
      label: "Members",
      objectPath: `${campaignId}/vm-1.mp3`,
      position: 1,
      matchField: "member_status",
      matchOperator: "in",
      matchValues: ["Current (Voting)"],
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    sessionCookieValue = undefined;
  });

  it("creates a conditional recording and uploads its MP3 to the row's path", async () => {
    const response = await createRoute(
      multipart({
        label: "Members",
        matchField: "member_status",
        matchOperator: "in",
        matchValues: JSON.stringify(["Current (Voting)"]),
      }),
      { params: Promise.resolve({ id: campaignId }) },
    );

    expect(response.status).toBe(200);
    expect(createVoicemail).toHaveBeenCalledWith(
      {
        campaignId,
        label: "Members",
        matchField: "member_status",
        matchOperator: "in",
        matchValues: ["Current (Voting)"],
      },
      expect.anything(),
    );
    expect(uploadVoicemailObject).toHaveBeenCalledWith(`${campaignId}/vm-1.mp3`, expect.anything());
  });

  it("rejects a create with no MP3", async () => {
    const response = await createRoute(multipart({ label: "Members" }, false), {
      params: Promise.resolve({ id: campaignId }),
    });

    expect(response.status).toBe(400);
    expect(createVoicemail).not.toHaveBeenCalled();
  });

  it("rejects a field outside the whitelist", async () => {
    const response = await createRoute(
      multipart({
        label: "Ontario",
        matchField: "province",
        matchOperator: "in",
        matchValues: JSON.stringify(["ON"]),
      }),
      { params: Promise.resolve({ id: campaignId }) },
    );

    expect(response.status).toBe(400);
    expect(createVoicemail).not.toHaveBeenCalled();
  });

  it("deletes the row and its storage object together", async () => {
    const response = await deleteRoute(
      new Request("http://localhost", { method: "DELETE" }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }) },
    );

    expect(response.status).toBe(200);
    expect(deleteVoicemailObject).toHaveBeenCalledWith(`${campaignId}/vm-1.mp3`);
  });

  it("refuses to delete a recording belonging to another campaign", async () => {
    findById.mockResolvedValue({
      id: "vm-1",
      campaignId: "99999999-9999-4999-8999-999999999999",
      objectPath: "other.mp3",
      matchField: null,
    });

    const response = await deleteRoute(
      new Request("http://localhost", { method: "DELETE" }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }) },
    );

    expect(response.status).toBe(404);
    expect(deleteVoicemail).not.toHaveBeenCalled();
    expect(deleteVoicemailObject).not.toHaveBeenCalled();
  });

  it("surfaces a refused default deletion as a 400", async () => {
    const { VoicemailServiceError } = await import("@/lib/campaigns/voicemail-service");
    deleteVoicemail.mockRejectedValue(
      new VoicemailServiceError("DEFAULT_REQUIRED", "Delete the conditional recordings first."),
    );

    const response = await deleteRoute(
      new Request("http://localhost", { method: "DELETE" }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-default" }) },
    );

    expect(response.status).toBe(400);
    expect(deleteVoicemailObject).not.toHaveBeenCalled();
  });

  it("edits a rule without touching its MP3", async () => {
    const body = new FormData();
    body.set("matchField", "member_status");
    body.set("matchOperator", "not_in");
    body.set("matchValues", JSON.stringify(["Expired (Non-Voting)", "Lapsed (Non-Voting)"]));

    const response = await patchRoute(
      new Request("http://localhost", { method: "PATCH", body }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }) },
    );

    expect(response.status).toBe(200);
    expect(updateVoicemailCondition).toHaveBeenCalledWith(
      "vm-1",
      {
        matchField: "member_status",
        matchOperator: "not_in",
        matchValues: ["Expired (Non-Voting)", "Lapsed (Non-Voting)"],
      },
      expect.anything(),
    );
    expect(uploadVoicemailObject).not.toHaveBeenCalled();
  });

  it("replaces the MP3 at the row's existing path", async () => {
    const body = new FormData();
    body.set("file", new File([new Uint8Array([9])], "new.mp3", { type: "audio/mpeg" }));

    await patchRoute(new Request("http://localhost", { method: "PATCH", body }), {
      params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }),
    });

    expect(uploadVoicemailObject).toHaveBeenCalledWith(`${campaignId}/vm-1.mp3`, expect.anything());
    expect(updateVoicemailCondition).not.toHaveBeenCalled();
  });

  it("refuses to edit a recording belonging to another campaign", async () => {
    findById.mockResolvedValue({
      id: "vm-1",
      campaignId: "99999999-9999-4999-8999-999999999999",
      objectPath: "other.mp3",
      matchField: null,
    });

    const response = await patchRoute(
      new Request("http://localhost", { method: "PATCH", body: new FormData() }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }) },
    );

    expect(response.status).toBe(404);
  });

  it("moves a recording in the requested direction", async () => {
    const response = await moveRoute(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: "up" }),
      }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }) },
    );

    expect(response.status).toBe(200);
    expect(move).toHaveBeenCalledWith("vm-1", "up");
  });

  it("refuses to move a recording belonging to another campaign", async () => {
    findById.mockResolvedValue({
      id: "vm-1",
      campaignId: "99999999-9999-4999-8999-999999999999",
      objectPath: "other.mp3",
      matchField: null,
    });

    const response = await moveRoute(
      new Request("http://localhost", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction: "up" }),
      }),
      { params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }) },
    );

    expect(response.status).toBe(404);
    expect(move).not.toHaveBeenCalled();
  });

  it("rejects a label paired with an invalid matchField before writing the label", async () => {
    const body = new FormData();
    body.set("label", "Members");
    body.set("matchField", "province");
    body.set("matchOperator", "in");
    body.set("matchValues", JSON.stringify(["ON"]));

    const response = await patchRoute(new Request("http://localhost", { method: "PATCH", body }), {
      params: Promise.resolve({ id: campaignId, voicemailId: "vm-1" }),
    });

    expect(response.status).toBe(400);
    expect(updateLabel).not.toHaveBeenCalled();
    expect(updateVoicemailCondition).not.toHaveBeenCalled();
  });
});
