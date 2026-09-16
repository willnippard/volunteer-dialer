import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignVoicemailList } from "@/components/campaign-voicemail-list";

const refresh = vi.fn();

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const campaignId = "11111111-1111-4111-8111-111111111111";

const recordings = [
  {
    id: "vm-members",
    label: "Members",
    position: 1,
    matchField: "member_status" as const,
    matchOperator: "in" as const,
    matchValues: ["Current (Voting)"],
    hasAudio: true,
  },
  {
    id: "vm-default",
    label: "Default",
    position: 0,
    matchField: null,
    matchOperator: null,
    matchValues: null,
    hasAudio: false,
  },
];

const fieldValues = {
  member_status: ["Current (Voting)", "Expired (Non-Voting)"],
  preferred_language: ["en_US", "fr_CA"],
  tags: ["green party member", "youth"],
};

describe("CampaignVoicemailList", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    refresh.mockReset();
  });

  it("summarises each recording's condition and renders the default last", () => {
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    expect(screen.getByText(/Membership status is one of Current \(Voting\)/)).toBeInTheDocument();
    expect(screen.getByText("Everyone else")).toBeInTheDocument();

    const labels = screen.getAllByRole("heading", { level: 3 }).map((node) => node.textContent);
    expect(labels).toEqual(["Members", "Default"]);
  });

  it("flags a recording that has no MP3 behind it", () => {
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    expect(screen.getByText("No MP3 uploaded")).toBeInTheDocument();
  });

  it("offers only values present in this campaign's contacts", async () => {
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    await user.selectOptions(screen.getByLabelText("Field"), "member_status");

    expect(screen.getByLabelText("Current (Voting)")).toBeInTheDocument();
    expect(screen.getByLabelText("Expired (Non-Voting)")).toBeInTheDocument();
    expect(screen.queryByLabelText("Lapsed (Non-Voting)")).not.toBeInTheDocument();
  });

  it("does not offer a second default when one already exists", () => {
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    const options = Array.from(screen.getByLabelText("Field").querySelectorAll("option")).map(
      (option) => option.textContent,
    );
    expect(options).not.toContain("Everyone else (default)");
    expect(options).toEqual(["Membership status", "Preferred language", "Tags"]);
  });

  it("offers only the default option when the campaign has no default yet", () => {
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={[recordings[0]]} fieldValues={fieldValues} />,
    );

    const options = Array.from(screen.getByLabelText("Field").querySelectorAll("option")).map(
      (option) => option.textContent,
    );
    expect(options).toEqual(["Everyone else (default)"]);
    expect(screen.queryByLabelText("Comparison")).not.toBeInTheDocument();
  });

  it("posts a move when the reorder button is clicked", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true }));
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    await user.click(screen.getByRole("button", { name: "Move Members down" }));

    expect(fetch).toHaveBeenCalledWith(
      `/api/admin/campaigns/${campaignId}/voicemails/vm-members/move`,
      expect.objectContaining({ method: "POST" }),
    );
  });
});
