import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FeedbackForm } from "@/components/feedback-form";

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
    render(<FeedbackForm onSubmit={onSubmit} />);

    await screen.findByRole("option", { name: "Strong supporter" });
    await user.selectOptions(screen.getByLabelText("Outcome"), "Reached");
    await user.selectOptions(screen.getByLabelText("Support level"), "Strong supporter");
    await user.type(screen.getByLabelText("Notes"), "Great chat");
    await user.click(screen.getByRole("button", { name: "Submit and continue" }));

    expect(onSubmit).toHaveBeenCalledWith({
      outcome: "reached",
      notes: "Great chat",
      supportLevel: "Strong supporter",
    });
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
});
