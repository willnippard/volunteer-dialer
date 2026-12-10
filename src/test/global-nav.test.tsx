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

const staffSession: Session = { id: "1", name: "Ada", role: "staff", staffId: "staff-1", orgId: "org-1" };
const volunteerSession: Session = {
  id: "2",
  name: "Vera",
  role: "volunteer",
  volunteerId: "volunteer-1",
  campaignId: "camp-1",
  orgId: "org-1",
};

describe("GlobalNav", () => {
  afterEach(() => {
    setSignOutLocked(false);
    vi.unstubAllEnvs();
  });

  it("links to each app and admin for a staff session", () => {
    render(<GlobalNav session={staffSession} locale="en" signOutLabel="Sign out" />);

    expect(screen.getByRole("link", { name: "Phone Bank" })).toHaveAttribute("href", "/campaigns");
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute("href", "/admin");
  });

  it("links across addresses when each app has its own", () => {
    vi.stubEnv("SUITE_ORIGIN", "https://www.example.ca");
    vi.stubEnv("PHONEBANK_ORIGIN", "https://phonebank.example.ca");
    render(<GlobalNav session={staffSession} locale="en" signOutLabel="Sign out" />);

    expect(screen.getByRole("link", { name: "Phone Bank" })).toHaveAttribute(
      "href",
      "https://phonebank.example.ca/campaigns",
    );
    expect(screen.getByRole("link", { name: "Admin" })).toHaveAttribute("href", "https://www.example.ca/admin");
  });

  // The sign-out button is the only way off some screens, so it has to be on
  // every one of them -- volunteer and admin alike.
  it("offers sign out to a staff session", () => {
    render(<GlobalNav session={staffSession} locale="en" signOutLabel="Sign out" />);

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

  it("does not link a volunteer to the admin panel", () => {
    render(<GlobalNav session={volunteerSession} locale="en" signOutLabel="Sign out" />);

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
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

describe("GlobalNav for door staff", () => {
  const eventSession: Session = { id: "3", name: "Samm", role: "event", orgId: "org-1" };

  // Door staff aren't choosing a language at a loud entrance, and the check-in
  // screen carries its own links -- so the nav gives them only the way out.
  it("offers sign out but no language toggle", () => {
    render(<GlobalNav session={eventSession} locale="en" signOutLabel="Sign out" />);

    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Language" })).not.toBeInTheDocument();
  });

  it("does not link door staff to the admin panel", () => {
    render(<GlobalNav session={eventSession} locale="en" signOutLabel="Sign out" />);

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });
});
