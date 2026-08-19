import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CallStatusRail } from "@/components/call-status";

describe("CallStatusRail", () => {
  it("gives the ringing state a distinct, bolder treatment", () => {
    render(<CallStatusRail status="ringing" elapsedSeconds={0} />);

    expect(screen.getByText("Ringing")).toHaveClass("signal-state--ringing");
  });

  it("does not apply the ringing treatment to other active states", () => {
    render(<CallStatusRail status="active" elapsedSeconds={12} />);

    expect(screen.getByText("Call active")).not.toHaveClass("signal-state--ringing");
  });
});
