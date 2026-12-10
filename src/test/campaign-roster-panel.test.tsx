import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignRosterPanel } from "@/phonebank/components/campaign-roster-panel";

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

describe("CampaignRosterPanel adding a volunteer", () => {
  const priya = { volunteerId: "v1", displayName: "Priya Sharma" };
  const elodie = { volunteerId: "v2", displayName: "Élodie Gagnon" };
  const input = () => screen.getByRole("combobox", { name: "Add a volunteer" });
  const body = () => JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    render(
      <CampaignRosterPanel
        campaignId="c1"
        requireRoster={false}
        roster={[priya]}
        organizationVolunteers={[priya, elodie]}
      />,
    );
  });

  it("suggests only volunteers not on the list, ignoring accents, and adds the one clicked", async () => {
    await userEvent.click(input());
    expect(screen.getAllByRole("option").map((node) => node.textContent)).toEqual(["Élodie Gagnon"]);

    await userEvent.type(input(), "elod");
    await userEvent.click(screen.getByRole("option", { name: "Élodie Gagnon" }));

    expect(body()).toEqual({ volunteerId: "v2" });
    expect(input()).toHaveValue("");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("offers to add a name nobody has", async () => {
    await userEvent.type(input(), "Jane Doe");
    await userEvent.click(screen.getByRole("option", { name: "Add “Jane Doe” as a new volunteer" }));

    expect(body()).toEqual({ name: "Jane Doe" });
  });

  it("doesn't offer someone already on the list as new", async () => {
    await userEvent.type(input(), "priya sharma");

    expect(screen.queryByRole("option")).not.toBeInTheDocument();
  });

  it("works from the keyboard", async () => {
    await userEvent.type(input(), "elod{ArrowDown}");
    expect(input()).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { selected: true }).id,
    );
    await userEvent.keyboard("{Enter}");

    expect(body()).toEqual({ volunteerId: "v2" });
  });

  it("adds exactly what was typed on Enter when nothing is highlighted", async () => {
    await userEvent.type(input(), "Elod{Enter}");

    expect(body()).toEqual({ name: "Elod" });
  });

  it("closes on Escape and keeps the text", async () => {
    await userEvent.type(input(), "elod{Escape}");

    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(input()).toHaveValue("elod");
  });
});
