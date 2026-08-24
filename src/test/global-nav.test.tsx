import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GlobalNav } from "@/components/global-nav";
import type { Session } from "@/lib/auth/session";

const adminSession: Session = { id: "1", name: "Ada", role: "admin", campaignId: null };
const volunteerSession: Session = { id: "2", name: "Vera", role: "volunteer", campaignId: "camp-1" };

describe("GlobalNav", () => {
  it("links to the admin panel for an admin session", () => {
    render(<GlobalNav session={adminSession} />);

    expect(screen.getByRole("link", { name: "Admin panel" })).toHaveAttribute("href", "/admin");
  });

  it("renders nothing for a volunteer session", () => {
    const { container } = render(<GlobalNav session={volunteerSession} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when there is no session", () => {
    const { container } = render(<GlobalNav session={null} />);

    expect(container).toBeEmptyDOMElement();
  });
});
