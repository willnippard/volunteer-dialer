import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FeedbackForm } from "@/phonebank/components/feedback-form";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

describe("FeedbackForm", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(fetch).mockResolvedValue(json({ labels: ["Strong supporter", "Undecided"] }));
  });

  it("loads support level options and blocks submission without an outcome", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(screen.getByText("Choose an outcome before submitting.")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("submits the chosen outcome, support level, and notes", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} callbacksEnabled />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.selectOptions(screen.getByLabelText("Support level"), "Strong supporter");
    await user.type(screen.getByLabelText("Notes on call"), "Great chat");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith({
      outcome: "reached",
      notes: "Great chat",
      supportLevel: "Strong supporter",
      updateNeeded: false,
      updateNeededNotes: "",
      callbackRequested: false,
      callbackDays: [],
      callbackTimes: [],
    });
  });

  it("shows and submits the update-needed detail once the checkbox is checked", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    expect(screen.queryByLabelText("What needs updating?")).not.toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: "Update needed" }));
    await user.type(screen.getByLabelText("What needs updating?"), "New phone number");
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        updateNeeded: true,
        updateNeededNotes: "New phone number",
      }),
    );
  });

  it("defaults a requested callback to 'any time' with no days/times required", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} callbacksEnabled />);

    await screen.findByRole("option", { name: "Strong supporter" });
    expect(screen.queryByText("Which day(s)?")).not.toBeInTheDocument();

    await user.click(screen.getByRole("checkbox", { name: "Callback requested" }));
    expect(screen.getByRole("checkbox", { name: "Any time works" })).toBeChecked();
    expect(screen.queryByText("Which day(s)?")).not.toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        callbackRequested: true,
        callbackDays: [],
        callbackTimes: [],
      }),
    );
  });

  it("shows and submits specific days/times once 'any time' is unchecked", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} callbacksEnabled />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.click(screen.getByRole("checkbox", { name: "Callback requested" }));
    await user.click(screen.getByRole("checkbox", { name: "Any time works" }));

    await user.click(screen.getByRole("checkbox", { name: "Mon" }));
    await user.click(screen.getByRole("checkbox", { name: "Wed" }));
    await user.click(screen.getByRole("checkbox", { name: "Morning" }));

    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        callbackRequested: true,
        callbackDays: ["monday", "wednesday"],
        callbackTimes: ["morning"],
      }),
    );
  });

  it("blocks submission when 'any time' is unchecked but no day or time is picked", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} callbacksEnabled />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.click(screen.getByRole("checkbox", { name: "Callback requested" }));
    await user.click(screen.getByRole("checkbox", { name: "Any time works" }));
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(
      screen.getByText("Choose at least one day and one time of day, or leave \"Any time works\" checked."),
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("drops days/times when the callback checkbox is unchecked, even if some were already picked", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} callbacksEnabled />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.click(screen.getByRole("checkbox", { name: "Callback requested" }));
    await user.click(screen.getByRole("checkbox", { name: "Any time works" }));
    await user.click(screen.getByRole("checkbox", { name: "Mon" }));
    await user.click(screen.getByRole("checkbox", { name: "Morning" }));
    await user.click(screen.getByRole("checkbox", { name: "Callback requested" }));

    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        callbackRequested: false,
        callbackDays: [],
        callbackTimes: [],
      }),
    );
  });

  it("blocks submission and disables the button while the call is still in progress", async () => {
    const onSubmit = vi.fn();
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} canSubmit={false} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");

    expect(screen.getByRole("button", { name: "Submit and continue" })).toBeDisabled();
    expect(screen.getByText("Available once the call ends.")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("shows an error and stays enabled again when submission fails", async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error("The feedback could not be submitted."));
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(await screen.findByText("The feedback could not be submitted.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit and continue" })).toBeEnabled();
  });

  // Off by default and for most campaigns: an unused field is one more thing
  // between a volunteer and the next call.
  it("hides the callback section unless the campaign collects callbacks", async () => {
    const onSubmit = vi.fn();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await screen.findByRole("option", { name: "Strong supporter" });

    expect(screen.queryByText("Callback requested")).not.toBeInTheDocument();
  });

  it("offers the callback section when the campaign collects callbacks", async () => {
    const onSubmit = vi.fn();
    render(<FeedbackForm onSubmit={onSubmit} callbacksEnabled />);

    await screen.findByRole("option", { name: "Strong supporter" });

    expect(screen.getByText("Callback requested")).toBeInTheDocument();
  });

  it("submits no callback for a campaign that does not collect them", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<FeedbackForm onSubmit={onSubmit} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ callbackRequested: false, callbackDays: [], callbackTimes: [] }),
    );
  });
});
