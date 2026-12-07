import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifySessionToken } from "@/lib/auth/session";

// vi.hoisted, because vi.mock factories are lifted above the imports and would
// otherwise touch these before they exist.
const {
  requireEventSession,
  getDefaultOrganizationId,
  createQomonClient,
  searchContacts,
  checkIn,
  createWalkIn,
  listPendingQomonPushes,
  markPushed,
  findOrCreateTag,
  logInteraction,
} = vi.hoisted(() => ({
  requireEventSession: vi.fn(),
  getDefaultOrganizationId: vi.fn(),
  createQomonClient: vi.fn(),
  searchContacts: vi.fn(),
  checkIn: vi.fn(),
  createWalkIn: vi.fn(),
  listPendingQomonPushes: vi.fn(),
  markPushed: vi.fn(),
  findOrCreateTag: vi.fn(),
  logInteraction: vi.fn(),
}));

vi.mock("@/lib/qomon/client", () => ({ createQomonClient }));

vi.mock("@/lib/organizations/credentials", () => ({ getDefaultOrganizationId }));

vi.mock("@/lib/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/session")>(
    "@/lib/auth/session",
  );
  return { ...actual, requireEventSession };
});

vi.mock("@/lib/check-in/supabase-repository", () => ({
  SupabaseCheckInRepository: class {
    searchContacts = searchContacts;
    checkIn = checkIn;
    createWalkIn = createWalkIn;
    listPendingQomonPushes = listPendingQomonPushes;
    markPushed = markPushed;
    markPushFailed = vi.fn();
  },
}));

const { POST: signIn } = await import("@/app/api/check-in/sign-in/route");
const { GET: search } = await import("@/app/api/check-in/search/route");
const { POST: doCheckIn } = await import("@/app/api/check-in/route");
const { POST: addWalkInRoute } = await import("@/app/api/check-in/walk-in/route");
const { POST: pushRoute } = await import("@/app/api/check-in/push/route");

function post(path: string, body: unknown) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubEnv("AUTH_SESSION_SECRET", "test-session-secret");
  vi.stubEnv("EVENT_CHECK_IN_PASSWORD", "door-2026");
  requireEventSession.mockResolvedValue({
    id: "s1",
    name: "Samm",
    role: "event",
    orgId: "org-1",
  });
  getDefaultOrganizationId.mockResolvedValue("org-default");
  createQomonClient.mockResolvedValue({ findOrCreateTag, logInteraction });
  searchContacts.mockResolvedValue([]);
  checkIn.mockResolvedValue([]);
  listPendingQomonPushes.mockResolvedValue([]);
  findOrCreateTag.mockResolvedValue({ id: 77 });
  logInteraction.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("POST /api/check-in/sign-in", () => {
  it("sets a signed event session carrying the name typed at the door and the default organization", async () => {
    const response = await signIn(post("/api/check-in/sign-in", { name: "Samm", password: "door-2026" }));

    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie") ?? "";
    const token = /dialer_session=([^;]+)/.exec(cookie)?.[1] ?? "";
    expect(verifySessionToken("test-session-secret", decodeURIComponent(token))).toMatchObject({
      name: "Samm",
      role: "event",
      orgId: "org-default",
    });
  });

  it("rejects the wrong password without setting a cookie", async () => {
    const response = await signIn(post("/api/check-in/sign-in", { name: "Samm", password: "nope" }));

    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("requires a name, because every check-in is attributed to one", async () => {
    const response = await signIn(post("/api/check-in/sign-in", { name: "  ", password: "door-2026" }));

    expect(response.status).toBe(401);
  });

  it("refuses to sign anyone in when no event password is configured", async () => {
    // Otherwise an unset env var would turn the door screen into an open door.
    vi.stubEnv("EVENT_CHECK_IN_PASSWORD", "");

    const response = await signIn(post("/api/check-in/sign-in", { name: "Samm", password: "" }));

    expect(response.status).toBe(500);
  });
});

describe("GET /api/check-in/search", () => {
  it("returns nothing for a query too short to be useful", async () => {
    const response = await search(new Request("http://localhost/api/check-in/search?q=a"));

    expect(await response.json()).toEqual({ results: [] });
    expect(searchContacts).not.toHaveBeenCalled();
  });

  it("passes a real query through to the repository", async () => {
    searchContacts.mockResolvedValue([
      {
        id: "c1",
        qomonId: 1,
        firstName: "Avalon",
        lastName: "Nicholls",
        city: "Kitchener",
        membershipStatus: null,
        registered: false,
    isMember: false,
        checkedInAt: null,
        checkedInBy: null,
      },
    ]);

    const response = await search(new Request("http://localhost/api/check-in/search?q=Nicholls"));

    expect(response.status).toBe(200);
    expect((await response.json()).results).toHaveLength(1);
    expect(searchContacts).toHaveBeenCalledWith(["nicholls"], expect.any(String), 50);
  });

  it("refuses a caller without a door session", async () => {
    const { AuthorizationError } = await import("@/lib/auth/session");
    requireEventSession.mockRejectedValue(new AuthorizationError());

    const response = await search(new Request("http://localhost/api/check-in/search?q=Nicholls"));

    expect(response.status).toBe(401);
    expect(searchContacts).not.toHaveBeenCalled();
  });
});

describe("POST /api/check-in", () => {
  it("checks the selected people in under the signed-in door staffer's name", async () => {
    checkIn.mockResolvedValue(["c1", "c2"]);

    const response = await doCheckIn(post("/api/check-in", { contactIds: ["c1", "c2"] }));

    expect(response.status).toBe(200);
    expect(checkIn).toHaveBeenCalledWith(expect.any(String), ["c1", "c2"], "Samm");
    expect(await response.json()).toEqual({ checkedIn: ["c1", "c2"], alreadyCheckedIn: [] });
  });

  it("reports a re-tapped person as already checked in, not as an error", async () => {
    checkIn.mockResolvedValue([]);

    const response = await doCheckIn(post("/api/check-in", { contactIds: ["c1"] }));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ checkedIn: [], alreadyCheckedIn: ["c1"] });
  });

  it("rejects an empty selection", async () => {
    const response = await doCheckIn(post("/api/check-in", { contactIds: [] }));

    expect(response.status).toBe(400);
  });

  it("ignores anything in the body that is not a string id", async () => {
    const response = await doCheckIn(post("/api/check-in", { contactIds: [1, null, "c1"] }));

    expect(response.status).toBe(200);
    expect(checkIn).toHaveBeenCalledWith(expect.any(String), ["c1"], "Samm");
  });
});

describe("POST /api/check-in/walk-in", () => {
  it("creates the walk-in and checks them in", async () => {
    const created = {
      id: "w1",
      qomonId: null,
      firstName: "Duncan",
      lastName: "Clemens",
      city: null,
      membershipStatus: null,
      registered: false,
    isMember: false,
      checkedInAt: null,
      checkedInBy: null,
    };
    createWalkIn.mockResolvedValue(created);
    checkIn.mockResolvedValue(["w1"]);

    const response = await addWalkInRoute(
      post("/api/check-in/walk-in", {
        firstName: "Duncan",
        lastName: "Clemens",
        email: "",
        mobile: "6135550102",
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ contact: created });
  });

  it("returns the validation message when the walk-in is unreachable", async () => {
    const response = await addWalkInRoute(
      post("/api/check-in/walk-in", {
        firstName: "Duncan",
        lastName: "Clemens",
        email: "",
        mobile: "",
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Enter a mobile number or an email." });
    expect(createWalkIn).not.toHaveBeenCalled();
  });
});

describe("POST /api/check-in/push", () => {
  it("pushes the pending check-ins and reports the counts", async () => {
    listPendingQomonPushes.mockResolvedValue([
      {
        checkInId: "ci1",
        qomonId: 168235051,
        checkedInBy: "Samm",
        checkedInAt: "2026-09-28T23:15:00.000Z",
      },
    ]);

    const response = await pushRoute();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ pushed: 1, failed: 0 });
    expect(markPushed).toHaveBeenCalledWith("ci1");
    // Qomon credentials are the door session's organization's.
    expect(createQomonClient).toHaveBeenCalledWith("org-1");
  });

  it("answers 503 when the organization has no Qomon key", async () => {
    createQomonClient.mockResolvedValue(null);

    const response = await pushRoute();

    expect(response.status).toBe(503);
    expect(listPendingQomonPushes).not.toHaveBeenCalled();
  });

  it("refuses a caller without a door session", async () => {
    const { AuthorizationError } = await import("@/lib/auth/session");
    requireEventSession.mockRejectedValue(new AuthorizationError());

    const response = await pushRoute();

    expect(response.status).toBe(401);
    expect(logInteraction).not.toHaveBeenCalled();
  });
});
