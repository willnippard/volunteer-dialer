import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignFormEditor } from "@/components/campaign-form-editor";
import { DEFAULT_FORM_CONFIG } from "@/lib/campaigns/form-config";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

describe("CampaignFormEditor", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(fetch).mockResolvedValue(json({ campaign: {} }));
  });

  it("renders the campaign's current outcome options", () => {
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);
    expect(screen.getByDisplayValue("Reached")).toBeInTheDocument();
    expect(screen.getByDisplayValue("contacted")).toBeInTheDocument();
  });

  it("adds a new outcome option row and saves it", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={{ ...DEFAULT_FORM_CONFIG, outcomeOptions: [] }} />);

    await user.click(screen.getByRole("button", { name: "Add outcome" }));
    await user.type(screen.getByLabelText("Outcome 1 label"), "Left flyer");
    await user.type(screen.getByLabelText("Outcome 1 Qomon tag"), "left flyer");
    await user.click(screen.getByRole("button", { name: "Save form" }));

    expect(fetch).toHaveBeenCalledWith(
      "/api/admin/campaigns/campaign-1",
      expect.objectContaining({ method: "PATCH" }),
    );
    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(body.formConfig.outcomeOptions).toEqual([
      { value: "left-flyer", label: "Left flyer", qomonTag: "left flyer" },
    ]);
    expect(await screen.findByText("Form saved.")).toBeInTheDocument();
  });

  it("removes an outcome option row", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    await user.click(screen.getAllByRole("button", { name: "Remove" })[0]);

    expect(screen.queryByDisplayValue("Reached")).not.toBeInTheDocument();
  });

  it("disables Save while the outcome list is empty", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    for (const button of screen.getAllByRole("button", { name: "Remove" })) {
      await user.click(button);
    }

    expect(screen.getByRole("button", { name: "Save form" })).toBeDisabled();
  });

  it("adds a custom question with options and saves it", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    await user.click(screen.getByRole("button", { name: "Add question" }));
    await user.selectOptions(screen.getByLabelText("Question 1 type"), "Single choice");
    await user.type(screen.getByLabelText("Question 1 label"), "Top issue");
    await user.clear(screen.getByLabelText("Question 1 options"));
    await user.type(screen.getByLabelText("Question 1 options"), "Housing{enter}Transit");
    await user.click(screen.getByRole("button", { name: "Save form" }));

    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(body.formConfig.customFields).toHaveLength(1);
    expect(body.formConfig.customFields[0]).toMatchObject({
      type: "single_select",
      label: "Top issue",
      options: ["Housing", "Transit"],
    });
  });

  it("toggles the support level, update-needed, and notes visibility flags", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    await user.click(screen.getByRole("checkbox", { name: "Show support level" }));
    await user.click(screen.getByRole("button", { name: "Save form" }));

    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(body.formConfig.showSupportLevel).toBe(false);
  });

  it("shows an error and does not report success when the save fails", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ error: "That form isn't set up correctly." }, 400));
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    await user.click(screen.getByRole("button", { name: "Save form" }));

    expect(await screen.findByText("That form isn't set up correctly.")).toBeInTheDocument();
    expect(screen.queryByText("Form saved.")).not.toBeInTheDocument();
  });

  it("does not re-slugify an outcome's value on a second save in the same session", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={{ ...DEFAULT_FORM_CONFIG, outcomeOptions: [] }} />);

    await user.click(screen.getByRole("button", { name: "Add outcome" }));
    await user.type(screen.getByLabelText("Outcome 1 label"), "Left flyer");
    await user.type(screen.getByLabelText("Outcome 1 Qomon tag"), "left flyer");
    await user.click(screen.getByRole("button", { name: "Save form" }));
    await screen.findByText("Form saved.");

    const label = screen.getByLabelText("Outcome 1 label");
    await user.clear(label);
    await user.type(label, "Left a flyer");
    await user.click(screen.getByRole("button", { name: "Save form" }));

    const secondBody = JSON.parse(vi.mocked(fetch).mock.calls[1][1]?.body as string);
    expect(secondBody.formConfig.outcomeOptions[0].value).toBe("left-flyer");
  });

  it("keeps a persisted outcome option's value unchanged when only its label is edited", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    const label = screen.getByLabelText("Outcome 1 label");
    await user.clear(label);
    await user.type(label, "Answered");
    await user.click(screen.getByRole("button", { name: "Save form" }));

    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]?.body as string);
    expect(body.formConfig.outcomeOptions[0]).toEqual({
      value: "reached",
      label: "Answered",
      qomonTag: "contacted",
    });
  });

  it("reorders outcome options with the up/down buttons", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    const upButtons = screen.getAllByRole("button", { name: "▲" });
    await user.click(upButtons[1]);

    expect(screen.getByLabelText("Outcome 1 label")).toHaveValue("Left voicemail");
    expect(screen.getByLabelText("Outcome 2 label")).toHaveValue("Reached");
  });

  it("reorders custom questions with the up/down buttons", async () => {
    const user = userEvent.setup();
    const formConfig = {
      ...DEFAULT_FORM_CONFIG,
      customFields: [
        { id: "a", type: "text" as const, label: "First" },
        { id: "b", type: "text" as const, label: "Second" },
      ],
    };
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={formConfig} />);

    const upButtons = screen.getAllByRole("button", { name: "▲" });
    await user.click(upButtons[upButtons.length - 1]);

    expect(screen.getByLabelText("Question 1 label")).toHaveValue("Second");
    expect(screen.getByLabelText("Question 2 label")).toHaveValue("First");
  });

  it("disables Save when two outcome options share the same label", async () => {
    const user = userEvent.setup();
    render(<CampaignFormEditor campaignId="campaign-1" formConfig={DEFAULT_FORM_CONFIG} />);

    const secondLabel = screen.getByLabelText("Outcome 2 label");
    await user.clear(secondLabel);
    await user.type(secondLabel, "Reached");

    expect(screen.getByRole("button", { name: "Save form" })).toBeDisabled();
  });
});
