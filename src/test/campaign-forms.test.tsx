import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignPasswordForm } from "@/components/campaign-password-form";
import { CreateCampaignForm } from "@/components/create-campaign-form";

const refresh = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh }),
}));

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("CreateCampaignForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    refresh.mockReset();
  });

  const admins = [
    { id: "admin-1", name: "Ana" },
    { id: "admin-2", name: "Will" },
  ];

  it("submits the name, password, and selected owners", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ campaign: { id: "campaign-1" } }));
    const user = userEvent.setup();
    render(<CreateCampaignForm admins={admins} />);

    await user.type(screen.getByLabelText("Campaign name"), "Spring Canvass");
    await user.type(screen.getByLabelText("Volunteer password"), "long-enough-1");
    await user.click(screen.getByLabelText("Ana"));
    await user.click(screen.getByRole("button", { name: "Create campaign" }));

    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/campaigns",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          name: "Spring Canvass",
          volunteerPassword: "long-enough-1",
          ownerAdminIds: ["admin-1"],
        }),
      }),
    );
  });

  it("blocks submission of a short password without calling fetch", async () => {
    const user = userEvent.setup();
    render(<CreateCampaignForm admins={admins} />);

    await user.type(screen.getByLabelText("Campaign name"), "Spring Canvass");
    await user.type(screen.getByLabelText("Volunteer password"), "short");
    await user.click(screen.getByRole("button", { name: "Create campaign" }));

    expect(screen.getByText("Volunteer password must be at least 8 characters.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows the server error when creation fails", async () => {
    vi.mocked(fetch).mockResolvedValue(
      json({ error: "Another active campaign already uses that password. Choose a different one." }, 400),
    );
    const user = userEvent.setup();
    render(<CreateCampaignForm admins={admins} />);

    await user.type(screen.getByLabelText("Campaign name"), "Spring Canvass");
    await user.type(screen.getByLabelText("Volunteer password"), "long-enough-1");
    await user.click(screen.getByRole("button", { name: "Create campaign" }));

    expect(
      await screen.findByText("Another active campaign already uses that password. Choose a different one."),
    ).toBeInTheDocument();
  });
});

describe("CampaignPasswordForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  it("submits the new password and shows a confirmation on success", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true }));
    const user = userEvent.setup();
    render(<CampaignPasswordForm campaignId="campaign-1" />);

    await user.type(screen.getByLabelText("New volunteer password"), "new-password-123");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(await screen.findByText("Password updated.")).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/campaigns/campaign-1/password",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ newPassword: "new-password-123" }),
      }),
    );
  });

  it("blocks submission of a short password without calling fetch", async () => {
    const user = userEvent.setup();
    render(<CampaignPasswordForm campaignId="campaign-1" />);

    await user.type(screen.getByLabelText("New volunteer password"), "short");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(screen.getByText("Password must be at least 8 characters.")).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("shows the server error on failure", async () => {
    vi.mocked(fetch).mockResolvedValue(
      json({ error: "Another active campaign already uses that password. Choose a different one." }, 400),
    );
    const user = userEvent.setup();
    render(<CampaignPasswordForm campaignId="campaign-1" />);

    await user.type(screen.getByLabelText("New volunteer password"), "new-password-123");
    await user.click(screen.getByRole("button", { name: "Change password" }));

    expect(
      await screen.findByText("Another active campaign already uses that password. Choose a different one."),
    ).toBeInTheDocument();
  });
});
