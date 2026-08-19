import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ContactCard } from "@/components/contact-card";

const contact = {
  id: "44444444-4444-4444-8444-444444444444",
  firstName: "Alex",
  lastName: "Chen",
  totalDonations: 125.5,
  memberStatus: "Member",
};

describe("ContactCard", () => {
  it("shows the contact's name, donations, and status without any phone number", () => {
    render(<ContactCard contact={contact} disabled={false} onCall={vi.fn()} />);

    expect(screen.getByRole("heading", { name: "Alex Chen" })).toBeInTheDocument();
    expect(screen.getByText("$125.50")).toBeInTheDocument();
    expect(screen.getByText("Member")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\+1\d{10}/);
  });

  it("shows a fallback when member status is unknown", () => {
    render(
      <ContactCard
        contact={{ ...contact, memberStatus: null }}
        disabled={false}
        onCall={vi.fn()}
      />,
    );

    expect(screen.getByText("Unknown")).toBeInTheDocument();
  });

  it("calls onCall when the Call button is clicked", async () => {
    const onCall = vi.fn();
    const user = userEvent.setup();
    render(<ContactCard contact={contact} disabled={false} onCall={onCall} />);

    await user.click(screen.getByRole("button", { name: "Call" }));

    expect(onCall).toHaveBeenCalledOnce();
  });

  it("disables the Call button while starting", () => {
    render(<ContactCard contact={contact} disabled onCall={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Call" })).toBeDisabled();
  });
});
