import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Door } from "@/components/check-in/door";

const links = {
  signupUrl: "https://action.qomon.org/3728b90b-rally-for-mike-morrice/",
  youthMembershipUrl: "https://www.greenparty.ca/en/youth-membership-application",
  adultMembershipUrl: "https://www.greenparty.ca/en/civicrm/contribute/transact?reset=1&id=131",
};

const avalon = {
  id: "c1",
  qomonId: 168235051,
  firstName: "Avalon",
  lastName: "Nicholls",
  city: "Kitchener",
  membershipStatus: "Member",
  registered: false,
    isMember: false,
  checkedInAt: null,
  checkedInBy: null,
};

const duncan = {
  id: "c2",
  qomonId: 168230919,
  firstName: "Duncan",
  lastName: "Clemens",
  city: "Kitchener",
  membershipStatus: null,
  registered: false,
    isMember: false,
  checkedInAt: null,
  checkedInBy: null,
};

const alreadyIn = {
  ...duncan,
  id: "c3",
  firstName: "Lisa",
  lastName: "Barlow Busch",
  checkedInAt: "2026-09-28T23:12:00.000Z",
  checkedInBy: "Samm",
};

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// Routes each call by URL so a test only has to say what the server holds.
function server(options: {
  results?: unknown[];
  checkInStatus?: number;
  checkInBody?: unknown;
  checkInReject?: boolean;
}) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.startsWith("/api/check-in/search")) {
      return jsonResponse({ results: options.results ?? [] });
    }
    if (url === "/api/check-in") {
      if (options.checkInReject) throw new TypeError("Failed to fetch");
      return jsonResponse(
        options.checkInBody ?? { checkedIn: [], alreadyCheckedIn: [] },
        options.checkInStatus ?? 200,
      );
    }
    if (url === "/api/check-in/push") return jsonResponse({ pushed: 0, failed: 0 });
    return jsonResponse({});
  });
}

function row(name: string) {
  return screen.getByRole("button", { name: new RegExp(name) });
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function searchFor(user: ReturnType<typeof userEvent.setup>, term: string) {
  await user.type(screen.getByRole("searchbox", { name: /search/i }), term);
  await vi.advanceTimersByTimeAsync(400);
}

describe("Door", () => {
  it("shows the people matching a search", async () => {
    vi.stubGlobal("fetch", server({ results: [avalon, duncan] }));
    const user = userEvent.setup();
    render(<Door staffName="Samm" links={links} />);

    await searchFor(user, "kitchener");

    await waitFor(() => expect(screen.getByText("Avalon Nicholls")).toBeInTheDocument());
    expect(screen.getByText("Duncan Clemens")).toBeInTheDocument();
  });

  it("does not search on a single character", async () => {
    const fetchMock = server({ results: [avalon] });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Door staffName="Samm" links={links} />);

    await searchFor(user, "a");

    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining("/api/check-in/search"),
      expect.anything(),
    );
  });

  it("selects on tap and deselects on a second tap", async () => {
    vi.stubGlobal("fetch", server({ results: [avalon, duncan] }));
    const user = userEvent.setup();
    render(<Door staffName="Samm" links={links} />);
    await searchFor(user, "kitchener");
    await waitFor(() => expect(screen.getByText("Avalon Nicholls")).toBeInTheDocument());

    await user.click(row("Avalon Nicholls"));
    expect(row("Avalon Nicholls")).toHaveAttribute("aria-pressed", "true");

    await user.click(row("Avalon Nicholls"));
    expect(row("Avalon Nicholls")).toHaveAttribute("aria-pressed", "false");
  });

  it("counts the selection on the action button so a family can be confirmed before tapping", async () => {
    vi.stubGlobal("fetch", server({ results: [avalon, duncan] }));
    const user = userEvent.setup();
    render(<Door staffName="Samm" links={links} />);
    await searchFor(user, "kitchener");
    await waitFor(() => expect(screen.getByText("Avalon Nicholls")).toBeInTheDocument());

    expect(screen.getByRole("button", { name: /check in/i })).toBeDisabled();

    await user.click(row("Avalon Nicholls"));
    expect(screen.getByRole("button", { name: "Check in 1 person" })).toBeEnabled();

    await user.click(row("Duncan Clemens"));
    expect(screen.getByRole("button", { name: "Check in 2 people" })).toBeEnabled();
  });

  it("sends the selected people and clears the selection", async () => {
    const fetchMock = server({
      results: [avalon, duncan],
      checkInBody: { checkedIn: ["c1"], alreadyCheckedIn: [] },
    });
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<Door staffName="Samm" links={links} />);
    await searchFor(user, "kitchener");
    await waitFor(() => expect(screen.getByText("Avalon Nicholls")).toBeInTheDocument());

    await user.click(row("Avalon Nicholls"));
    await user.click(screen.getByRole("button", { name: "Check in 1 person" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/check-in",
        expect.objectContaining({ body: JSON.stringify({ contactIds: ["c1"] }) }),
      ),
    );
    await waitFor(() => expect(screen.getByRole("button", { name: /check in/i })).toBeDisabled());
  });

  it("marks someone already checked in and refuses to select them again", async () => {
    vi.stubGlobal("fetch", server({ results: [alreadyIn] }));
    const user = userEvent.setup();
    render(<Door staffName="Samm" links={links} />);
    await searchFor(user, "barlow");
    await waitFor(() => expect(screen.getByText("Lisa Barlow Busch")).toBeInTheDocument());

    const entry = row("Lisa Barlow Busch");
    expect(entry).toBeDisabled();
    expect(within(entry).getByText("Samm")).toBeInTheDocument();

    await user.click(entry);
    expect(screen.getByRole("button", { name: /check in/i })).toBeDisabled();
  });

  it("keeps people queued and says so when the network drops mid-check-in", async () => {
    vi.stubGlobal("fetch", server({ results: [avalon], checkInReject: true }));
    const user = userEvent.setup();
    render(<Door staffName="Samm" links={links} />);
    await searchFor(user, "nicholls");
    await waitFor(() => expect(screen.getByText("Avalon Nicholls")).toBeInTheDocument());

    await user.click(row("Avalon Nicholls"));
    await user.click(screen.getByRole("button", { name: "Check in 1 person" }));

    // The door keeps moving: the tap is held, not lost, and staff can see it.
    // Queried by text, not role: the search field has its own status region.
    await waitFor(() => expect(screen.getByText(/1 person waiting to send/i)).toBeInTheDocument());
  });

  it("badges a member, and leaves everyone else unbadged", async () => {
    vi.stubGlobal("fetch", server({ results: [{ ...avalon, isMember: true }, duncan] }));
    const user = userEvent.setup();
    render(<Door staffName="Samm" links={links} />);
    await searchFor(user, "kitchener");
    await waitFor(() => expect(screen.getByText("Avalon Nicholls")).toBeInTheDocument());

    expect(within(row("Avalon Nicholls")).getByText("Member")).toBeInTheDocument();
    expect(within(row("Duncan Clemens")).queryByText("Member")).toBeNull();
  });

  it("opens the add-someone form when a search finds nobody, and puts the screen into a plain scrolling mode", async () => {
    vi.stubGlobal("fetch", server({ results: [] }));
    const user = userEvent.setup();
    const { container } = render(<Door staffName="Samm" links={links} />);
    await searchFor(user, "nobodyhere");

    await waitFor(() =>
      expect(screen.getByRole("button", { name: /add someone new/i })).toBeInTheDocument(),
    );
    await user.click(screen.getByRole("button", { name: /add someone new/i }));

    // The sticky header and fixed confirm bar both overlap the form on a phone,
    // so the container drops into a mode where neither is positioned.
    expect(container.querySelector(".door--adding")).not.toBeNull();
    for (const field of [/first name/i, /last name/i, /mobile/i, /email/i, /notes/i]) {
      expect(screen.getByLabelText(field)).toBeInTheDocument();
    }
  });

  it("offers the sign-up and membership links the door needs", () => {
    vi.stubGlobal("fetch", server({}));
    render(<Door staffName="Samm" links={links} />);

    expect(screen.getByRole("link", { name: /event page/i })).toHaveAttribute(
      "href",
      links.signupUrl,
    );
    expect(screen.getByRole("link", { name: /youth membership/i })).toHaveAttribute(
      "href",
      links.youthMembershipUrl,
    );
    expect(screen.getByRole("link", { name: /adult membership/i })).toHaveAttribute(
      "href",
      links.adultMembershipUrl,
    );
  });
});
