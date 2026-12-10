import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignRosterPanel } from "@/components/campaign-roster-panel";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const anyone = () => screen.getByRole("radio", { name: /Anyone with the password/ });
const listOnly = () => screen.getByRole("radio", { name: /Only people on the list/ });

function renderPanel(requireRoster: boolean) {
  render(<CampaignRosterPanel campaignId="c1" requireRoster={requireRoster} roster={[]} organizationVolunteers={[]} />);
}

describe("CampaignRosterPanel sign-in choice", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    refresh.mockReset();
  });

  it.each([true, false])("shows the current setting (roster only: %s)", (requireRoster) => {
    renderPanel(requireRoster);

    expect((listOnly() as HTMLInputElement).checked).toBe(requireRoster);
    expect((anyone() as HTMLInputElement).checked).toBe(!requireRoster);
  });

  it("saves as soon as one is chosen", async () => {
    renderPanel(false);

    await userEvent.click(listOnly());

    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toEqual({ requireRoster: true });
    expect(listOnly()).toBeChecked();
  });

  it("goes back to what's saved when saving fails", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "Nope." }), { status: 403 }));
    renderPanel(false);

    await userEvent.click(listOnly());

    expect(await screen.findByText("Nope.")).toBeInTheDocument();
    expect(anyone()).toBeChecked();
  });
});
