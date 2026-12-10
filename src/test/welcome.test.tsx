import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Welcome } from "@/phonebank/components/welcome";

describe("Welcome", () => {
  it("offers a test call (outline) and a way into the tutorial (primary)", () => {
    render(<Welcome />);

    const testCallLink = screen.getByRole("link", { name: "Test your setup" });
    expect(testCallLink).toHaveAttribute("href", "/test-setup");
    expect(testCallLink.className).toContain("button--outline");

    const tutorialLink = screen.getByRole("link", { name: "Ready to get calling?" });
    expect(tutorialLink).toHaveAttribute("href", "/tutorial");
    expect(tutorialLink.className).toContain("button--primary");
  });
});
