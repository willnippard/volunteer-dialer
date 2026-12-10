import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignVoicemailList } from "@/phonebank/components/campaign-voicemail-list";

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
    expect(labels).toEqual(["Members", "Default", "Add a recording"]);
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

    await user.click(screen.getByRole("button", { name: "Move down: Members" }));

    expect(fetch).toHaveBeenCalledWith(
      `/api/admin/campaigns/${campaignId}/voicemails/vm-members/move`,
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("submits the label and file when adding a recording", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ voicemail: { id: "vm-new" } }));
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    await user.type(screen.getByLabelText("Name"), "Spanish voicemail");
    const file = new File(["fake-mp3-bytes"], "spanish.mp3", { type: "audio/mpeg" });
    await user.upload(screen.getByLabelText("MP3"), file);
    await user.click(screen.getByRole("button", { name: "Add recording" }));

    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());

    expect(fetch).toHaveBeenCalledWith(
      `/api/admin/campaigns/${campaignId}/voicemails`,
      expect.objectContaining({ method: "POST" }),
    );
    const [, init] = vi.mocked(fetch).mock.calls[0];
    const body = init?.body as FormData;
    expect(body.get("label")).toBe("Spanish voicemail");
    expect((body.get("file") as File).name).toBe("spanish.mp3");
  });

  it("deletes a recording once the admin confirms", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true }));
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    await user.click(screen.getByRole("button", { name: "Delete: Members" }));
    expect(fetch).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Yes, delete Members" }));

    expect(fetch).toHaveBeenCalledWith(
      `/api/admin/campaigns/${campaignId}/voicemails/vm-members`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("keeps the Add form's own state untouched by opening or saving a row's edit form", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ ok: true }));
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    // The Add form starts on "member_status" because a default already
    // exists; switch it to "tags" and pick a value, before ever touching
    // the row's edit form.
    const addFieldSelect = screen.getByLabelText("Field") as HTMLSelectElement;
    await user.selectOptions(addFieldSelect, "tags");
    await user.click(screen.getByLabelText("green party member"));
    expect(addFieldSelect.value).toBe("tags");

    // Opening a row's edit form must not overwrite the Add form's state --
    // the two forms have separate state.
    await user.click(screen.getByRole("button", { name: "Edit rule: Members" }));
    expect(addFieldSelect.value).toBe("tags");
    expect((screen.getByLabelText("green party member") as HTMLInputElement).checked).toBe(true);

    // Saving the edit must not touch it either.
    await user.click(screen.getByRole("button", { name: "Save rule" }));
    await vi.waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(addFieldSelect.value).toBe("tags");
    expect((screen.getByLabelText("green party member") as HTMLInputElement).checked).toBe(true);
  });

  it("resets the Add form's field once the campaign gets its default, so the select doesn't go blank", () => {
    const { rerender } = render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={[]} fieldValues={fieldValues} />,
    );

    const fieldSelect = screen.getByLabelText("Field") as HTMLSelectElement;
    expect(fieldSelect.value).toBe("");

    // Simulates router.refresh() re-rendering this component with the
    // campaign's newly created default now included in `voicemails` --
    // exactly what happens right after handleCreate's own reset ran with the
    // stale `hasDefault` it captured when the handler was defined.
    rerender(
      <CampaignVoicemailList campaignId={campaignId} voicemails={[recordings[1]]} fieldValues={fieldValues} />,
    );

    expect(fieldSelect.value).toBe("member_status");
  });

  it("shows a delete failure inside the row that raised it, not at the bottom of the page", async () => {
    vi.mocked(fetch).mockResolvedValue(
      json({ error: "Delete the conditional recordings first." }, 400),
    );
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    await user.click(screen.getByRole("button", { name: "Delete: Default" }));
    await user.click(screen.getByRole("button", { name: "Yes, delete Default" }));

    const defaultRow = screen
      .getByRole("heading", { level: 3, name: "Default" })
      .closest(".campaign-voicemail-row") as HTMLElement;
    const membersRow = screen
      .getByRole("heading", { level: 3, name: "Members" })
      .closest(".campaign-voicemail-row") as HTMLElement;

    expect(
      await within(defaultRow).findByText("Delete the conditional recordings first."),
    ).toBeInTheDocument();
    expect(
      within(membersRow).queryByText("Delete the conditional recordings first."),
    ).not.toBeInTheDocument();
    expect(screen.getAllByText("Delete the conditional recordings first.")).toHaveLength(1);
  });

  it("keeps what was entered when adding a recording fails", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ error: "That did not work." }, 400));
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    await user.type(screen.getByLabelText("Name"), "Lapsed");
    await user.click(screen.getByLabelText("Expired (Non-Voting)"));
    await user.upload(screen.getByLabelText("MP3"), new File(["x"], "vm.mp3", { type: "audio/mpeg" }));
    await user.click(screen.getByRole("button", { name: "Add recording" }));

    expect(await screen.findByText("That did not work.")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Lapsed");
    expect(screen.getByLabelText("Expired (Non-Voting)")).toBeChecked();
    expect((screen.getByLabelText("MP3") as HTMLInputElement).files).toHaveLength(1);
  });

  it("clears the form once a recording is added", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ voicemail: {} }));
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    await user.type(screen.getByLabelText("Name"), "Lapsed");
    await user.click(screen.getByLabelText("Expired (Non-Voting)"));
    await user.upload(screen.getByLabelText("MP3"), new File(["x"], "vm.mp3", { type: "audio/mpeg" }));
    await user.click(screen.getByRole("button", { name: "Add recording" }));

    await vi.waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue(""));
    expect((screen.getByLabelText("MP3") as HTMLInputElement).files).toHaveLength(0);
  });

  it("still shows a rule's value that no contact has any more", async () => {
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList
        campaignId={campaignId}
        voicemails={recordings}
        fieldValues={{ ...fieldValues, member_status: [] }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Edit rule: Members" }));

    expect(screen.getByLabelText("Current (Voting)")).toBeChecked();
  });

  it("leaves a recording alone when the admin cancels deleting it", async () => {
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );

    await user.click(screen.getByRole("button", { name: "Delete: Members" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("button", { name: "Yes, delete Members" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete: Members" })).toHaveFocus();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["MP3", "Replace MP3: Members"])("refuses an MP3 over 4 MB under %s", async (input) => {
    const user = userEvent.setup();
    render(
      <CampaignVoicemailList campaignId={campaignId} voicemails={recordings} fieldValues={fieldValues} />,
    );
    const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "big.mp3", { type: "audio/mpeg" });

    await user.upload(screen.getByLabelText(input), big);
    if (input === "MP3") await user.click(screen.getByRole("button", { name: "Add recording" }));

    expect(await screen.findByText(/That MP3 is 4\.1 MB\. The limit is 4 MB/)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
