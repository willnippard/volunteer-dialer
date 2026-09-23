import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignCallOrderForm } from "@/components/campaign-call-order-form";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const bodyOf = (call: number) =>
  JSON.parse(((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[call][1] as RequestInit).body as string);

describe("CampaignCallOrderForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ campaign: {} }), { status: 200 })));
  });

  it("turns donor prioritisation on without touching the membership setting", async () => {
    render(<CampaignCallOrderForm campaignId="c1" prioritizeDonors={false} deprioritizeMembers={false} />);

    await userEvent.click(screen.getByRole("button", { name: /prioritise donors/i }));

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(bodyOf(0)).toEqual({ prioritizeDonors: true });
  });

  it("turns membership deprioritisation on without touching the donor setting", async () => {
    render(<CampaignCallOrderForm campaignId="c1" prioritizeDonors={false} deprioritizeMembers={false} />);

    await userEvent.click(screen.getByRole("button", { name: /prioritise non-members/i }));

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(bodyOf(0)).toEqual({ deprioritizeMembers: true });
  });

  it("offers to turn each setting back off when it is already on", async () => {
    render(<CampaignCallOrderForm campaignId="c1" prioritizeDonors={true} deprioritizeMembers={true} />);

    await userEvent.click(screen.getByRole("button", { name: /stop prioritising donors/i }));
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(bodyOf(0)).toEqual({ prioritizeDonors: false });

    await userEvent.click(screen.getByRole("button", { name: /call everyone in random order/i }));
    await waitFor(() => expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(2));
    expect(bodyOf(1)).toEqual({ deprioritizeMembers: false });
  });

  it("scopes an error to the setting that failed", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Nope." }), { status: 403 })));
    render(<CampaignCallOrderForm campaignId="c1" prioritizeDonors={false} deprioritizeMembers={false} />);

    await userEvent.click(screen.getByRole("button", { name: /prioritise non-members/i }));

    const alerts = await screen.findAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent("Nope.");
  });
});
