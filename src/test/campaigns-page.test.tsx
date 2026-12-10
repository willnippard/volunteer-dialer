import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StaffActor } from "@/lib/auth/actor";
import { ALL_PERMISSIONS, NO_PERMISSIONS } from "@/lib/organizations/domain";

const loadStaffPage = vi.fn();
const listAccessibleCampaigns = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  redirect: (path: string) => {
    throw new Error(`redirect ${path}`);
  },
}));
vi.mock("@/lib/config", () => ({ hasPublicSupabaseConfig: () => true }));
vi.mock("@/lib/auth/staff-page", () => ({ loadStaffPage }));
vi.mock("@/phonebank/lib/campaigns/service", () => ({ listAccessibleCampaigns }));
vi.mock("@/phonebank/lib/campaigns/supabase-repository", () => ({ SupabaseCampaignRepository: class {} }));

const { default: CampaignsPage } = await import("@/app/(phonebank)/campaigns/page");

const organization = { id: "org-1", name: "Riverbend" };

function signedIn(overrides: Partial<StaffActor> = {}) {
  const actor: StaffActor = {
    staffId: "staff-1",
    name: "Pat",
    isSuperAdmin: false,
    mustChangePassword: false,
    orgId: "org-1",
    role: "org_admin",
    permissions: ALL_PERMISSIONS,
    ...overrides,
  };
  loadStaffPage.mockResolvedValue({ kind: "ok", actor, organization, organizations: [organization] });
}

const page = (tab?: string) => CampaignsPage({ searchParams: Promise.resolve({ tab }) });

describe("CampaignsPage", () => {
  beforeEach(() => {
    listAccessibleCampaigns.mockResolvedValue([{ id: "camp-1", name: "Spring Canvass" }]);
  });

  it("links each campaign to its settings", async () => {
    signedIn();
    render(await page());
    expect(screen.getByRole("link", { name: /Spring Canvass/ })).toHaveAttribute("href", "/campaigns/camp-1");
  });

  it("lets an org admin create a campaign", async () => {
    signedIn();
    render(await page("create"));
    expect(screen.getByRole("button", { name: "Create campaign" })).toBeInTheDocument();
  });

  it("doesn't offer an organizer the create form, even by URL", async () => {
    signedIn({ role: "organizer", permissions: NO_PERMISSIONS });
    render(await page("create"));
    expect(screen.queryByRole("link", { name: "Create a campaign" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create campaign" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Spring Canvass/ })).toBeInTheDocument();
  });

  it("sends someone with a temporary password to change it first", async () => {
    signedIn({ mustChangePassword: true });
    await expect(page()).rejects.toThrow("redirect /admin");
  });

  it("sends a signed-out visitor to sign in", async () => {
    loadStaffPage.mockResolvedValue({ kind: "signed-out" });
    await expect(page()).rejects.toThrow("redirect /");
  });

  it("refuses a volunteer without loading any campaigns", async () => {
    loadStaffPage.mockResolvedValue({ kind: "not-staff" });
    render(await page());
    expect(screen.getByRole("heading", { name: "Not authorized." })).toBeInTheDocument();
    expect(listAccessibleCampaigns).not.toHaveBeenCalled();
  });
});
