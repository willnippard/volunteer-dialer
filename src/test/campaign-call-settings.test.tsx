import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignCallSettingsForm } from "@/phonebank/components/campaign-call-settings-form";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const box = (name: RegExp) => screen.getByRole("checkbox", { name });
const body = () => JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);

const settings = [
  ["prioritizeDonors", /Call donors first/],
  ["deprioritizeMembers", /Call members last/],
  ["callbacksEnabled", /Ask about callbacks/],
] as const;
const all = (on: boolean) => ({ prioritizeDonors: on, deprioritizeMembers: on, callbacksEnabled: on });

describe("CampaignCallSettingsForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    refresh.mockReset();
  });

  it.each(settings)("turns %s on without touching the others", async (field, name) => {
    render(<CampaignCallSettingsForm campaignId="c1" {...all(false)} />);

    await userEvent.click(box(name));

    expect(body()).toEqual({ [field]: true });
    expect(box(name)).toBeChecked();
    expect(refresh).toHaveBeenCalled();
  });

  it.each(settings)("shows %s as on, and turns it off", async (field, name) => {
    render(<CampaignCallSettingsForm campaignId="c1" {...all(true)} />);
    expect(box(name)).toBeChecked();

    await userEvent.click(box(name));

    expect(body()).toEqual({ [field]: false });
  });

  it("unticks a setting that failed to save, and says why", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify({ error: "Nope." }), { status: 403 }));
    render(<CampaignCallSettingsForm campaignId="c1" {...all(false)} />);

    await userEvent.click(box(/Call members last/));

    expect(await screen.findAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("alert")).toHaveTextContent("Nope.");
    expect(box(/Call members last/)).not.toBeChecked();
  });
});
