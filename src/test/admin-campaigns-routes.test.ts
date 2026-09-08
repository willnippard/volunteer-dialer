import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionToken } from "@/lib/auth/session";

const resolveAdminActor = vi.fn();
const createCampaign = vi.fn();
const renameCampaign = vi.fn();
const setCampaignCallScript = vi.fn();
const setCampaignFormConfig = vi.fn();
const setCampaignPassword = vi.fn();
const addCampaignOwner = vi.fn();
const removeCampaignOwner = vi.fn();
const getManagedCampaign = vi.fn();
const uploadCampaignVoicemail = vi.fn();

vi.mock("@/lib/auth/admins", () => ({ resolveAdminActor }));
vi.mock("@/lib/campaigns/supabase-repository", () => ({ SupabaseCampaignRepository: class {} }));
vi.mock("@/lib/campaigns/service", () => ({
  createCampaign,
  renameCampaign,
  setCampaignCallScript,
  setCampaignFormConfig,
  setCampaignPassword,
  addCampaignOwner,
  removeCampaignOwner,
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
vi.mock("@/lib/campaigns/voicemail", () => ({ uploadCampaignVoicemail }));

let sessionCookieValue: string | undefined;

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "dialer_session" && sessionCookieValue ? { value: sessionCookieValue } : undefined,
  }),
}));

const { POST: createCampaignRoute } = await import("@/app/api/admin/campaigns/route");
const { PATCH: patchCampaignRoute } = await import("@/app/api/admin/campaigns/[id]/route");
const { POST: setPasswordRoute } = await import("@/app/api/admin/campaigns/[id]/password/route");
const { POST: addOwnerRoute } = await import("@/app/api/admin/campaigns/[id]/owners/route");
const { DELETE: removeOwnerRoute } = await import("@/app/api/admin/campaigns/[id]/owners/[adminId]/route");
const { POST: uploadVoicemailRoute } = await import("@/app/api/admin/campaigns/[id]/voicemail/route");

const actor = { id: "admin-1", name: "Will", isSuperAdmin: true };

function jsonRequest(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("admin campaign routes", () => {
  beforeEach(() => {
    vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
    sessionCookieValue = createSessionToken("Will", "admin", null).token;
    resolveAdminActor.mockResolvedValue(actor);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    sessionCookieValue = undefined;
  });

  it("POST /api/admin/campaigns creates a campaign and returns it", async () => {
    createCampaign.mockResolvedValue({ id: "campaign-1", name: "Spring Canvass", slug: "spring-canvass" });

    const response = await createCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns", {
        name: "Spring Canvass",
        volunteerPassword: "long-enough-1",
        ownerAdminIds: ["admin-2"],
      }),
    );

    expect(response.status).toBe(200);
    expect(createCampaign).toHaveBeenCalledWith(
      { name: "Spring Canvass", volunteerPassword: "long-enough-1", ownerAdminIds: ["admin-2"] },
      actor,
      expect.anything(),
    );
    const body = await response.json();
    expect(body.campaign).toEqual({ id: "campaign-1", name: "Spring Canvass", slug: "spring-canvass" });
  });

  it("POST /api/admin/campaigns rejects an unauthenticated request", async () => {
    sessionCookieValue = undefined;

    const response = await createCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns", { name: "X", volunteerPassword: "long-enough-1", ownerAdminIds: [] }),
    );

    expect(response.status).toBe(401);
    expect(createCampaign).not.toHaveBeenCalled();
  });

  it("PATCH /api/admin/campaigns/[id] renames and updates the call script", async () => {
    getManagedCampaign.mockResolvedValue({ id: "campaign-1", name: "New name", callScript: "New script" });

    const response = await patchCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1", { name: "New name", callScript: "New script" }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(200);
    expect(renameCampaign).toHaveBeenCalledWith("campaign-1", "New name", actor, expect.anything());
    expect(setCampaignCallScript).toHaveBeenCalledWith("campaign-1", "New script", actor, expect.anything());
  });

  it("PATCH /api/admin/campaigns/[id] updates the form config", async () => {
    getManagedCampaign.mockResolvedValue({ id: "campaign-1" });
    const formConfig = {
      outcomeOptions: [{ value: "reached", label: "Reached", qomonTag: "contacted" }],
      showSupportLevel: true,
      showUpdateNeeded: true,
      showNotes: true,
      customFields: [],
    };

    const response = await patchCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1", { formConfig }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(200);
    expect(setCampaignFormConfig).toHaveBeenCalledWith("campaign-1", formConfig, actor, expect.anything());
  });

  it("POST /api/admin/campaigns/[id]/password updates the password", async () => {
    setCampaignPassword.mockResolvedValue(undefined);

    const response = await setPasswordRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1/password", { newPassword: "new-password-123" }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(200);
    expect(setCampaignPassword).toHaveBeenCalledWith("campaign-1", "new-password-123", actor, expect.anything());
  });

  it("POST /api/admin/campaigns/[id]/owners adds an owner", async () => {
    addCampaignOwner.mockResolvedValue(undefined);

    const response = await addOwnerRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1/owners", { adminId: "admin-2" }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(200);
    expect(addCampaignOwner).toHaveBeenCalledWith("campaign-1", "admin-2", actor, expect.anything());
  });

  it("DELETE /api/admin/campaigns/[id]/owners/[adminId] removes an owner", async () => {
    removeCampaignOwner.mockResolvedValue(undefined);

    const response = await removeOwnerRoute(new Request("http://localhost/api/admin/campaigns/campaign-1/owners/admin-2"), {
      params: Promise.resolve({ id: "campaign-1", adminId: "admin-2" }),
    });

    expect(response.status).toBe(200);
    expect(removeCampaignOwner).toHaveBeenCalledWith("campaign-1", "admin-2", actor, expect.anything());
  });

  it("POST /api/admin/campaigns/[id]/voicemail rejects a request with no file", async () => {
    getManagedCampaign.mockResolvedValue({ id: "campaign-1" });

    const response = await uploadVoicemailRoute(
      new Request("http://localhost/api/admin/campaigns/campaign-1/voicemail", {
        method: "POST",
        body: new FormData(),
      }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(400);
    expect(uploadCampaignVoicemail).not.toHaveBeenCalled();
  });

  it("POST /api/admin/campaigns/[id]/voicemail uploads a valid file", async () => {
    getManagedCampaign.mockResolvedValue({ id: "campaign-1" });
    uploadCampaignVoicemail.mockResolvedValue(undefined);

    const formData = new FormData();
    formData.set("file", new File(["fake-mp3-bytes"], "voicemail.mp3", { type: "audio/mpeg" }));

    const response = await uploadVoicemailRoute(
      new Request("http://localhost/api/admin/campaigns/campaign-1/voicemail", { method: "POST", body: formData }),
      { params: Promise.resolve({ id: "campaign-1" }) },
    );

    expect(response.status).toBe(200);
    expect(uploadCampaignVoicemail).toHaveBeenCalledWith("campaign-1", expect.any(File));
  });
});
