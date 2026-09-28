import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GlobalNav } from "@/components/global-nav";
import type { Session } from "@/lib/auth/session";
import { setSignOutLocked } from "@/lib/ui/sign-out-lock";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("@/lib/i18n/actions", () => ({
  setLocale: vi.fn(),
}));

const adminSession: Session = { id: "1", name: "Ada", role: "admin", campaignId: null };
const volunteerSession: Session = { id: "2", name: "Vera", role: "volunteer", campaignId: "camp-1" };

describe("GlobalNav", () => {
  afterEach(() => setSignOutLocked(false));

  it("links to the admin panel for an admin session", () => {
    render(<GlobalNav session={adminSession} locale="en" signOutLabel="Sign out" />);

    expect(screen.getByRole("link", { name: "Admin panel" })).toHaveAttribute("href", "/admin");
  });

  // The sign-out button is the only way off some screens, so it has to be on
  // every one of them -- volunteer and admin alike.
  it("offers sign out to an admin session", () => {
    render(<GlobalNav session={adminSession} locale="en" signOutLabel="Sign out" />);

    expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "FR" })).not.toBeInTheDocument();
  });

  it("offers sign out and the language toggle to a volunteer session", () => {
    render(<GlobalNav session={volunteerSession} locale="fr" signOutLabel="Se déconnecter" />);

    const button = screen.getByRole("button", { name: "Se déconnecter" });
    expect(button.closest("form")).toHaveAttribute("action", "/api/auth/sign-out");
    expect(button).toHaveAttribute("lang", "fr");
    expect(screen.getByRole("button", { name: "FR" })).toBeInTheDocument();
  });

  it("hides sign out when there is no session", () => {
    render(<GlobalNav session={null} locale="en" signOutLabel="Sign out" />);

    expect(screen.queryByRole("button", { name: "Sign out" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "EN" })).toBeInTheDocument();
  });

  it("disables sign out while the dialer holds the lock", () => {
    setSignOutLocked(true);
    render(<GlobalNav session={volunteerSession} locale="en" signOutLabel="Sign out" />);

    expect(screen.getByRole("button", { name: "Sign out" })).toBeDisabled();
  });
});
