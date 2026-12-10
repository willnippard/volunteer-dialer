import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignTitle } from "@/phonebank/components/campaign-title";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

describe("CampaignTitle", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    refresh.mockReset();
  });

  it("only offers editing to staff who can change settings", () => {
    render(<CampaignTitle campaignId="c1" name="Spring" canEdit={false} />);

    expect(screen.getByRole("heading", { level: 1, name: "Spring" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("renames the campaign in place", async () => {
    const user = userEvent.setup();
    render(<CampaignTitle campaignId="c1" name="Spring" canEdit />);

    await user.click(screen.getByRole("button", { name: "Edit name" }));
    await user.clear(screen.getByLabelText("Campaign name"));
    await user.type(screen.getByLabelText("Campaign name"), "Summer{Enter}");

    expect(await screen.findByRole("heading", { level: 1, name: "Summer" })).toBeInTheDocument();
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toEqual({ name: "Summer" });
    expect(refresh).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Edit name" })).toHaveFocus();
  });

  it("cancels without saving", async () => {
    const user = userEvent.setup();
    render(<CampaignTitle campaignId="c1" name="Spring" canEdit />);

    await user.click(screen.getByRole("button", { name: "Edit name" }));
    await user.type(screen.getByLabelText("Campaign name"), " typo{Escape}");

    expect(screen.getByRole("heading", { level: 1, name: "Spring" })).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("stays open with the error when saving fails", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "Nope." }), { status: 400 }));
    const user = userEvent.setup();
    render(<CampaignTitle campaignId="c1" name="Spring" canEdit />);

    await user.click(screen.getByRole("button", { name: "Edit name" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Nope.")).toBeInTheDocument();
    expect(screen.getByLabelText("Campaign name")).toHaveValue("Spring");
  });
});
