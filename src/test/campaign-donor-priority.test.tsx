import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignDonorPriorityForm } from "@/components/campaign-donor-priority-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

describe("CampaignDonorPriorityForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ campaign: {} }), { status: 200 })));
  });

  it("turns prioritisation on for a campaign that has it off", async () => {
    render(<CampaignDonorPriorityForm campaignId="c1" prioritizeDonors={false} />);

    await userEvent.click(screen.getByRole("button", { name: /prioriti/i }));

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("/api/admin/campaigns/c1");
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ prioritizeDonors: true });
  });

  it("turns it back off for a campaign that has it on", async () => {
    render(<CampaignDonorPriorityForm campaignId="c1" prioritizeDonors={true} />);

    await userEvent.click(screen.getByRole("button", { name: /prioriti/i }));

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    const [, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ prioritizeDonors: false });
  });

  it("shows the error when the request fails, leaving the state unchanged", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Nope." }), { status: 403 })));
    render(<CampaignDonorPriorityForm campaignId="c1" prioritizeDonors={false} />);

    await userEvent.click(screen.getByRole("button", { name: /prioriti/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Nope.");
  });
});
