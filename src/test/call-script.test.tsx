import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CallScript } from "@/phonebank/components/call-script";

describe("CallScript", () => {
  it("opens links in a new tab so the volunteer never loses the in-progress call", () => {
    render(<CallScript script="Read [the platform](https://example.org/platform) to them." />);

    const link = screen.getByRole("link", { name: "the platform" });
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", expect.stringContaining("noopener"));
  });
});
