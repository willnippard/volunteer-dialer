import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Tutorial } from "@/components/tutorial";

describe("Tutorial", () => {
  it("step 1 shows a Return link instead of Back, and links Next to step 2", () => {
    render(<Tutorial step={1} />);

    expect(screen.getByText("Here's what your first screen looks like")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Back" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Return" })).toHaveAttribute("href", "/test-setup");
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute("href", "/tutorial/2");
    expect(screen.getByRole("link", { name: "Skip tutorial" })).toHaveAttribute("href", "/dialer");
  });

  it("lays out step 1's Signal and Next Contact side by side, matching the preview's own left/right split", () => {
    const { container } = render(<Tutorial step={1} />);

    expect(container.querySelector(".tutorial-list--columns")).not.toBeNull();
  });

  it("step 2 links Back to step 1 and Next to step 3", () => {
    render(<Tutorial step={2} />);

    expect(screen.getByText("Call, or Skip")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back" })).toHaveAttribute("href", "/tutorial/1");
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute("href", "/tutorial/3");
  });

  it("calls out the call script on step 2 without describing its contents, since that varies per campaign", () => {
    render(<Tutorial step={2} />);

    expect(screen.getByText("Call script")).toBeInTheDocument();
    expect(screen.queryByText(/calling on behalf of/i)).not.toBeInTheDocument();
  });

  it("names which contact fields are shown, and puts the Call/Skip instructions side by side to match their buttons", () => {
    const { container } = render(<Tutorial step={2} />);

    expect(screen.getByText(/member status and location/i)).toBeInTheDocument();
    expect(container.querySelector(".tutorial-list--columns")).not.toBeNull();

    // The Contact information and Call script items explain the card as a
    // whole, so they span the full row instead of taking a side.
    const spanTerms = container.querySelectorAll(".tutorial-item--span dt");
    expect(Array.from(spanTerms).map((el) => el.textContent?.replace(/^\d+/, ""))).toEqual([
      "Contact information",
      "Call script",
    ]);

    // Call renders (and therefore sits) before Skip, matching the real
    // ContactCard's actual button order -- left is Call, right is Skip.
    const terms = container.querySelectorAll(".tutorial-item:not(.tutorial-item--span) dt");
    expect(Array.from(terms).map((el) => el.textContent?.replace(/^\d+/, ""))).toEqual([
      "Call",
      "Skip — return to pool",
    ]);
  });

  it("shows a link to the dialer labeled 'Open up your first call' on the last step, with no Next link", () => {
    render(<Tutorial step={4} />);

    expect(screen.getByText("Wrap up, then go again")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open up your first call" })).toHaveAttribute(
      "href",
      "/dialer",
    );
    expect(screen.queryByRole("link", { name: "Next" })).not.toBeInTheDocument();
  });

  it("numbers each text item to match a badge on its corresponding preview element", () => {
    const { container } = render(<Tutorial step={2} />);

    const listNumbers = Array.from(container.querySelectorAll(".tutorial-item-number")).map(
      (el) => el.textContent,
    );
    expect(listNumbers).toEqual(["1", "2", "3", "4"]);

    const previewNumbers = Array.from(
      container.querySelectorAll(".tutorial-preview-workspace .tutorial-preview-badge"),
    ).map((el) => el.textContent);
    expect(previewNumbers).toEqual(["1", "2", "3", "4"]);
  });

  it("puts step 1's Signal badge on the rail itself, since that's a shared component outside the workspace", () => {
    const { container } = render(<Tutorial step={1} />);

    const allBadges = Array.from(container.querySelectorAll(".tutorial-preview-badge")).map(
      (el) => el.textContent,
    );
    expect(allBadges).toEqual(["1", "2"]);
    expect(container.querySelector(".tutorial-preview-rail .tutorial-preview-badge")).not.toBeNull();
  });

  it("shows only the one preview state that matches the step, rail spotlighted on step 1", () => {
    const step1 = render(<Tutorial step={1} />);
    expect(step1.container.querySelector(".tutorial-preview-rail--active")).not.toBeNull();
    expect(step1.container.querySelector(".tutorial-preview-workspace")?.textContent).toContain(
      "Next Contact",
    );
    step1.unmount();

    const step2 = render(<Tutorial step={2} />);
    expect(step2.container.querySelector(".tutorial-preview-rail--active")).toBeNull();
    expect(step2.container.querySelector(".tutorial-preview-workspace")?.textContent).toContain(
      "Skip — return to pool",
    );
    step2.unmount();

    const step3 = render(<Tutorial step={3} />);
    expect(step3.container.querySelector(".tutorial-preview-workspace")?.textContent).toContain(
      "Hang up",
    );
    step3.unmount();

    const step4 = render(<Tutorial step={4} />);
    expect(step4.container.querySelector(".tutorial-preview-workspace")?.textContent).toContain(
      "Submit and continue",
    );
  });
});
