import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QomonHttpClient } from "@/lib/qomon/client";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}

describe("QomonHttpClient", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("logs an interaction with the outcome, comments, and tag", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ id: 1 }, 201));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await client.logInteraction(555, {
      outcome: "reached",
      notes: "Great chat",
      volunteerName: "Jamie",
      occurredAt: new Date("2026-08-18T12:00:00.000Z"),
      tagIds: [42],
    });

    expect(fetch).toHaveBeenCalledWith(
      "https://incoming.qomon.app/v1/contacts/555/interactions",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer key-123" }),
        body: JSON.stringify({
          type: "call",
          sub_type: "outgoing",
          date_of_event: "2026-08-18T12:00:00.000Z",
          title: "reached",
          comments: "Volunteer: Jamie\n\nGreat chat",
          tags: [{ id: 42 }],
        }),
      }),
    );
  });

  it("sends multiple tags when more than one applies (e.g. outcome + update needed)", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ id: 1 }, 201));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await client.logInteraction(555, {
      outcome: "reached",
      notes: null,
      volunteerName: "Jamie",
      occurredAt: new Date("2026-08-18T12:00:00.000Z"),
      tagIds: [42, 99],
    });

    expect(fetch).toHaveBeenCalledWith(
      "https://incoming.qomon.app/v1/contacts/555/interactions",
      expect.objectContaining({
        body: expect.stringContaining('"tags":[{"id":42},{"id":99}]'),
      }),
    );
  });

  it("throws a QomonApiError with the response status on failure", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ error: "nope" }, 500));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await expect(
      client.logInteraction(555, {
        outcome: "reached",
        notes: null,
        volunteerName: "Jamie",
        occurredAt: new Date(),
        tagIds: [42],
      }),
    ).rejects.toMatchObject({ status: 500 });
  });

  it("upserts only the contact's level of support, never PATCHing the whole contact", async () => {
    vi.mocked(fetch).mockResolvedValue(new Response("Accepted", { status: 202 }));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await client.updateSupportLevel(555, { formId: 120157, value: "undecided" });

    expect(fetch).toHaveBeenCalledWith(
      "https://incoming.qomon.app/contacts/upsert",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          kind: "contact",
          data: { id: 555, status: [{ id: 120157, value: "undecided" }] },
        }),
      }),
    );
  });

  it("reuses an existing tag id instead of creating a duplicate", async () => {
    vi.mocked(fetch).mockResolvedValue(json([{ id: 7, name: "contacted" }]));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    const tag = await client.findOrCreateTag("contacted");

    expect(tag).toEqual({ id: 7 });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("flattens the level-of-support form's refvalues into options", async () => {
    // Real response shape from a live Qomon space -- the options aren't a
    // flat array, they're nested under data.forms[].refvalues.
    vi.mocked(fetch).mockResolvedValue(
      json({
        status: "success",
        data: {
          forms: [
            {
              id: 120157,
              label: "Level of support",
              type: "radio",
              refvalues: [
                { id: 286176, label: "Convinced", value: "convinced" },
                { id: 286177, label: "Undecided", value: "undecided" },
                { id: 286178, label: "Not convinced", value: "not_convinced" },
              ],
            },
          ],
        },
      }),
    );
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    const levels = await client.listSupportLevels();

    expect(levels).toEqual([
      { id: 286176, label: "Convinced", formId: 120157, value: "convinced" },
      { id: 286177, label: "Undecided", formId: 120157, value: "undecided" },
      { id: 286178, label: "Not convinced", formId: 120157, value: "not_convinced" },
    ]);
  });

  it("returns an empty list when no level-of-support form exists", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ status: "success", data: { forms: [] } }));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    expect(await client.listSupportLevels()).toEqual([]);
  });

  it("creates a tag when no existing tag matches the label", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(json([{ id: 7, name: "left voicemail" }]))
      .mockResolvedValueOnce(json({ id: 9, name: "contacted" }, 201));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    const tag = await client.findOrCreateTag("contacted");

    expect(tag).toEqual({ id: 9 });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

describe("QomonHttpClient interaction type", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends a caller-supplied interaction type so a door check-in is not filed as a call", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ id: 1 }, 201));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await client.logInteraction(555, {
      outcome: "Checked in at the door",
      notes: null,
      volunteerName: "Samm",
      occurredAt: new Date("2026-09-28T23:15:00.000Z"),
      tagIds: [77],
      type: "meeting",
    });

    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
    expect(body.type).toBe("meeting");
    expect(body.sub_type).toBeUndefined();
  });

  it("still files an interaction as an outgoing call when no type is given", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ id: 1 }, 201));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await client.logInteraction(555, {
      outcome: "reached",
      notes: null,
      volunteerName: "Jamie",
      occurredAt: new Date("2026-08-18T12:00:00.000Z"),
      tagIds: [42],
    });

    const body = JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);
    expect(body.type).toBe("call");
    expect(body.sub_type).toBe("outgoing");
  });
});
