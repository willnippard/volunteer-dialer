import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContactCard } from "@/phonebank/components/contact-card";

const contact = {
  id: "44444444-4444-4444-8444-444444444444",
  firstName: "Alex",
  lastName: "Chen",
  memberStatus: "Member",
  preferredLanguage: "French",
  city: "Kitchener",
  riding: "Kitchener Centre",
  province: "ON",
  timezone: "America/Toronto",
  tags: [] as string[],
};

// Fixture with qomonId to test that it never leaks through PublicContact interface
const contactWithQomon = {
  ...contact,
  qomonId: 8888888,
} as unknown as typeof contact;

describe("ContactCard", () => {
  it("shows the contact's name and status without any phone number, donations, or Qomon ID", () => {
    render(
      <ContactCard
        contact={contactWithQomon}
        disabled={false}
        skipping={false}
        onCall={vi.fn()}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    expect(screen.getByRole("heading", { name: "Alex Chen" })).toBeInTheDocument();
    expect(screen.getByText("Member")).toBeInTheDocument();
    // Total donations was deliberately pulled from the UI (still lives in
    // the DB) -- assert it never renders, not just that some other field does.
    expect(screen.queryByText("Total donations")).not.toBeInTheDocument();
    expect(screen.getByText("Kitchener, ON")).toBeInTheDocument();
    expect(screen.getByText("Kitchener Centre")).toBeInTheDocument();
    expect(screen.getByText("French")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\+1\d{10}/);
    // Explicit assertion: Qomon ID must never appear in rendered output
    expect(document.body.textContent).not.toContain("8888888");
  });

  it("shows tags as pills", () => {
    render(
      <ContactCard
        contact={{ ...contact, tags: ["Board Member", "Newsletter"] }}
        disabled={false}
        skipping={false}
        onCall={vi.fn()}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    expect(screen.getByText("Board Member")).toBeInTheDocument();
    expect(screen.getByText("Newsletter")).toBeInTheDocument();
  });

  it("renders no tags section when there are no tags", () => {
    render(
      <ContactCard
        contact={contact}
        disabled={false}
        skipping={false}
        onCall={vi.fn()}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    expect(screen.queryByText("Tags")).not.toBeInTheDocument();
  });

  it("hides donor-tier tags entirely for now, keeping any other tags visible", () => {
    // Donor info is hidden org-wide for the time being (not just collapsed
    // into a "Prior donor" pill) -- see SHOW_PRIOR_DONOR_TAG in
    // contact-card.tsx.
    render(
      <ContactCard
        contact={{ ...contact, tags: ["Donor - Small", "Board Member"] }}
        disabled={false}
        skipping={false}
        onCall={vi.fn()}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    expect(screen.getByText("Board Member")).toBeInTheDocument();
    expect(screen.queryByText("Donor - Small")).not.toBeInTheDocument();
    expect(screen.queryByText("Prior donor")).not.toBeInTheDocument();
  });

  it("shows no tags section when every tag is a hidden donor-tier tag", () => {
    render(
      <ContactCard
        contact={{ ...contact, tags: ["Donor - Small", "Donor - Large"] }}
        disabled={false}
        skipping={false}
        onCall={vi.fn()}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    expect(screen.queryByText("Tags")).not.toBeInTheDocument();
  });

  it("shows a fallback when member status is unknown", () => {
    render(
      <ContactCard
        contact={{ ...contact, memberStatus: null }}
        disabled={false}
        skipping={false}
        onCall={vi.fn()}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });

  it("shows a fallback location when only one of city/province is known", () => {
    render(
      <ContactCard
        contact={{ ...contact, city: "Kitchener", province: null }}
        disabled={false}
        skipping={false}
        onCall={vi.fn()}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    expect(screen.getByText("Kitchener")).toBeInTheDocument();
  });

  it("shows a fallback location when neither city nor province is known", () => {
    render(
      <ContactCard
        contact={{ ...contact, city: null, province: null, riding: null, preferredLanguage: null }}
        disabled={false}
        skipping={false}
        onCall={vi.fn()}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    expect(screen.getAllByText("Unknown")).toHaveLength(3);
  });

  it("calls onCall when the Call button is clicked", async () => {
    const onCall = vi.fn();
    const user = userEvent.setup();
    render(
      <ContactCard
        contact={contact}
        disabled={false}
        skipping={false}
        onCall={onCall}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    await user.click(screen.getByRole("button", { name: "Call" }));

    expect(onCall).toHaveBeenCalledOnce();
  });

  it("disables the Call button while starting", () => {
    render(
      <ContactCard
        contact={contact}
        disabled
        skipping={false}
        onCall={vi.fn()}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    expect(screen.getByRole("button", { name: "Call" })).toBeDisabled();
  });

  describe("current local time", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-08-27T18:30:00.000Z"));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("shows the contact's current local time in the resolved timezone", () => {
      render(
        <ContactCard
          contact={{ ...contact, timezone: "America/Toronto" }}
          disabled={false}
          skipping={false}
          onCall={vi.fn()}
          onSkip={vi.fn()}
          callScript="Say hello."
        />,
      );

      expect(screen.getByText("Current local time")).toBeInTheDocument();
      expect(screen.getByText("2:30 p.m. EDT")).toBeInTheDocument();
    });

    it("ticks the displayed local time forward once a minute", () => {
      render(
        <ContactCard
          contact={{ ...contact, timezone: "America/Toronto" }}
          disabled={false}
          skipping={false}
          onCall={vi.fn()}
          onSkip={vi.fn()}
          callScript="Say hello."
        />,
      );

      expect(screen.getByText("2:30 p.m. EDT")).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(60_000);
      });

      expect(screen.getByText("2:31 p.m. EDT")).toBeInTheDocument();
    });

    it("shows a non-Eastern timezone when the server resolved one", () => {
      render(
        <ContactCard
          contact={{ ...contact, city: "Kenora", timezone: "America/Winnipeg" }}
          disabled={false}
          skipping={false}
          onCall={vi.fn()}
          onSkip={vi.fn()}
          callScript="Say hello."
        />,
      );

      expect(screen.getByText("1:30 p.m. CDT")).toBeInTheDocument();
    });

    it("omits the local time row when no timezone was resolved", () => {
      render(
        <ContactCard
          contact={{ ...contact, province: null, timezone: null }}
          disabled={false}
          skipping={false}
          onCall={vi.fn()}
          onSkip={vi.fn()}
          callScript="Say hello."
        />,
      );

      expect(screen.queryByText("Current local time")).not.toBeInTheDocument();
    });
  });

  it("calls onSkip when the skip button is clicked", async () => {
    const onSkip = vi.fn();
    const user = userEvent.setup();
    render(
      <ContactCard
        contact={contact}
        disabled={false}
        skipping={false}
        onCall={vi.fn()}
        onSkip={onSkip}
        callScript="Say hello."
      />,
    );

    await user.click(screen.getByRole("button", { name: "Skip — return to pool" }));

    expect(onSkip).toHaveBeenCalledOnce();
  });

  it("shows a skipping label and disables both buttons while a skip is in flight", () => {
    render(
      <ContactCard
        contact={contact}
        disabled
        skipping
        onCall={vi.fn()}
        onSkip={vi.fn()}
        callScript="Say hello."
      />,
    );

    expect(screen.getByRole("button", { name: "Skipping" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Call" })).toBeDisabled();
  });
});
