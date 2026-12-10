import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CallStatusRail } from "@/phonebank/components/call-status";

describe("CallStatusRail", () => {
  it("gives the ringing state a distinct, bolder treatment", () => {
    render(<CallStatusRail status="ringing" elapsedSeconds={0} />);

    expect(screen.getByText("Ringing")).toHaveClass("signal-state--ringing");
  });

  it("does not apply the ringing treatment to other active states", () => {
    render(<CallStatusRail status="active" elapsedSeconds={12} />);

    expect(screen.getByText("Call active")).not.toHaveClass("signal-state--ringing");
  });

  it("shows the real-call voicemail reminder by default", () => {
    render(<CallStatusRail status="active" elapsedSeconds={0} />);

    expect(
      screen.getByText("One call at a time. Listen for the voicemail beep before handing it off."),
    ).toBeInTheDocument();
  });

  it("shows a custom note in place of the voicemail reminder when given one", () => {
    render(<CallStatusRail status="active" elapsedSeconds={0} note="This is just a test call." />);

    expect(screen.getByText("This is just a test call.")).toBeInTheDocument();
    expect(
      screen.queryByText("One call at a time. Listen for the voicemail beep before handing it off."),
    ).not.toBeInTheDocument();
  });

  it("shows no note at all when given an empty one", () => {
    render(<CallStatusRail status="active" elapsedSeconds={0} note="" />);

    expect(
      screen.queryByText("One call at a time. Listen for the voicemail beep before handing it off."),
    ).not.toBeInTheDocument();
  });
});
