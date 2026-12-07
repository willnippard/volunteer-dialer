import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffActor } from "@/lib/auth/actor";
import { AuthorizationError } from "@/lib/auth/session";

const requireStaff = vi.fn();
const createCampaign = vi.fn();
const renameCampaign = vi.fn();
const setCampaignCallScript = vi.fn();
const setCampaignPrioritizeDonors = vi.fn();
const setCampaignDeprioritizeMembers = vi.fn();
const setCampaignCallbacksEnabled = vi.fn();
const setCampaignActive = vi.fn();
const setCampaignRequireRoster = vi.fn();
const setCampaignPassword = vi.fn();
const getManagedCampaign = vi.fn();
const getCampaignForSettings = vi.fn();
const uploadCampaignVoicemail = vi.fn();

vi.mock("@/lib/auth/guards", () => ({ requireStaff }));
vi.mock("@/lib/campaigns/supabase-repository", () => ({ SupabaseCampaignRepository: class {} }));
vi.mock("@/lib/campaigns/service", () => ({
  createCampaign,
  renameCampaign,
  setCampaignCallScript,
  setCampaignPrioritizeDonors,
  setCampaignDeprioritizeMembers,
  setCampaignCallbacksEnabled,
  setCampaignActive,
  setCampaignRequireRoster,
  setCampaignPassword,
  getManagedCampaign,
  getCampaignForSettings,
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

const { POST: createCampaignRoute } = await import("@/app/api/admin/campaigns/route");
const { PATCH: patchCampaignRoute } = await import("@/app/api/admin/campaigns/[id]/route");
const { POST: setPasswordRoute } = await import("@/app/api/admin/campaigns/[id]/password/route");
const { POST: uploadVoicemailRoute } = await import("@/app/api/admin/campaigns/[id]/voicemail/route");
const { CampaignServiceError } = await import("@/lib/campaigns/service");

const actor: StaffActor = {
  staffId: "admin-1",
  name: "Will",
  isSuperAdmin: false,
  mustChangePassword: false,
  orgId: "org-1",
  role: "org_admin",
  permissions: {
    texting_access: true,
    texting_send: true,
    phonebank_settings: true,
    phonebank_launch: true,
  },
};

function jsonRequest(url: string, body: unknown) {
  return new Request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const params = { params: Promise.resolve({ id: "campaign-1" }) };

describe("admin campaign routes", () => {
  beforeEach(() => {
    requireStaff.mockResolvedValue(actor);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("POST /api/admin/campaigns creates a campaign and returns it", async () => {
    createCampaign.mockResolvedValue({ id: "campaign-1", name: "Spring Canvass", slug: "spring-canvass" });

    const response = await createCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns", {
        name: "Spring Canvass",
        volunteerPassword: "long-enough-1",
      }),
    );

    expect(response.status).toBe(200);
    expect(createCampaign).toHaveBeenCalledWith(
      { name: "Spring Canvass", volunteerPassword: "long-enough-1" },
      actor,
      expect.anything(),
    );
    const body = await response.json();
    expect(body.campaign).toEqual({ id: "campaign-1", name: "Spring Canvass", slug: "spring-canvass" });
  });

  it("POST /api/admin/campaigns rejects an unauthenticated request", async () => {
    requireStaff.mockRejectedValue(new AuthorizationError());

    const response = await createCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns", { name: "X", volunteerPassword: "long-enough-1" }),
    );

    expect(response.status).toBe(401);
    expect(createCampaign).not.toHaveBeenCalled();
  });

  it("POST /api/admin/campaigns returns 403 when the service refuses an organizer", async () => {
    createCampaign.mockRejectedValue(
      new CampaignServiceError("NOT_AUTHORIZED", "Only an org admin can create campaigns."),
    );

    const response = await createCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns", { name: "X", volunteerPassword: "long-enough-1" }),
    );

    expect(response.status).toBe(403);
  });

  it("PATCH /api/admin/campaigns/[id] renames and updates the call script", async () => {
    getManagedCampaign.mockResolvedValue({ id: "campaign-1", name: "New name", callScript: "New script" });

    const response = await patchCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1", { name: "New name", callScript: "New script" }),
      params,
    );

    expect(response.status).toBe(200);
    expect(renameCampaign).toHaveBeenCalledWith("campaign-1", "New name", actor, expect.anything());
    expect(setCampaignCallScript).toHaveBeenCalledWith("campaign-1", "New script", actor, expect.anything());
    expect(setCampaignActive).not.toHaveBeenCalled();
    expect(setCampaignRequireRoster).not.toHaveBeenCalled();
  });

  it("PATCH /api/admin/campaigns/[id] opens or closes the campaign and toggles the roster requirement", async () => {
    getManagedCampaign.mockResolvedValue({ id: "campaign-1", isActive: false, requireRoster: true });

    const response = await patchCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1", { isActive: false, requireRoster: true }),
      params,
    );

    expect(response.status).toBe(200);
    expect(setCampaignActive).toHaveBeenCalledWith("campaign-1", false, actor, expect.anything());
    expect(setCampaignRequireRoster).toHaveBeenCalledWith("campaign-1", true, actor, expect.anything());
    expect(renameCampaign).not.toHaveBeenCalled();
    const body = await response.json();
    expect(body.campaign).toEqual({ id: "campaign-1", isActive: false, requireRoster: true });
  });

  it("PATCH /api/admin/campaigns/[id] returns 404 for a campaign in another organization", async () => {
    renameCampaign.mockRejectedValue(
      new CampaignServiceError("CAMPAIGN_NOT_FOUND", "That campaign could not be found."),
    );

    const response = await patchCampaignRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1", { name: "New name" }),
      params,
    );

    expect(response.status).toBe(404);
  });

  it("POST /api/admin/campaigns/[id]/password updates the password", async () => {
    setCampaignPassword.mockResolvedValue(undefined);

    const response = await setPasswordRoute(
      jsonRequest("http://localhost/api/admin/campaigns/campaign-1/password", { newPassword: "new-password-123" }),
      params,
    );

    expect(response.status).toBe(200);
    expect(setCampaignPassword).toHaveBeenCalledWith("campaign-1", "new-password-123", actor, expect.anything());
  });

  it("POST /api/admin/campaigns/[id]/voicemail rejects a request with no file", async () => {
    getCampaignForSettings.mockResolvedValue({ id: "campaign-1" });

    const response = await uploadVoicemailRoute(
      new Request("http://localhost/api/admin/campaigns/campaign-1/voicemail", {
        method: "POST",
        body: new FormData(),
      }),
      params,
    );

    expect(response.status).toBe(400);
    expect(uploadCampaignVoicemail).not.toHaveBeenCalled();
  });

  it("POST /api/admin/campaigns/[id]/voicemail uploads a valid file", async () => {
    getCampaignForSettings.mockResolvedValue({ id: "campaign-1" });
    uploadCampaignVoicemail.mockResolvedValue(undefined);

    const formData = new FormData();
    formData.set("file", new File(["fake-mp3-bytes"], "voicemail.mp3", { type: "audio/mpeg" }));

    const response = await uploadVoicemailRoute(
      new Request("http://localhost/api/admin/campaigns/campaign-1/voicemail", { method: "POST", body: formData }),
      params,
    );

    expect(response.status).toBe(200);
    expect(getCampaignForSettings).toHaveBeenCalledWith("campaign-1", actor, expect.anything());
    expect(uploadCampaignVoicemail).toHaveBeenCalledWith("campaign-1", expect.any(File));
  });

  it("POST /api/admin/campaigns/[id]/voicemail is refused without the settings permission", async () => {
    getCampaignForSettings.mockRejectedValue(
      new CampaignServiceError("NOT_AUTHORIZED", "Changing a phone bank's settings needs the phone bank settings permission."),
    );

    const formData = new FormData();
    formData.set("file", new File(["fake-mp3-bytes"], "voicemail.mp3", { type: "audio/mpeg" }));

    const response = await uploadVoicemailRoute(
      new Request("http://localhost/api/admin/campaigns/campaign-1/voicemail", { method: "POST", body: formData }),
      params,
    );

    expect(response.status).toBe(403);
    expect(uploadCampaignVoicemail).not.toHaveBeenCalled();
  });
});
