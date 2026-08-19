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
      tagId: 42,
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

  it("throws a QomonApiError with the response status on failure", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ error: "nope" }, 500));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await expect(
      client.logInteraction(555, {
        outcome: "reached",
        notes: null,
        volunteerName: "Jamie",
        occurredAt: new Date(),
        tagId: 42,
      }),
    ).rejects.toMatchObject({ status: 500 });
  });

  it("PATCHes the contact's status field to update support level", async () => {
    vi.mocked(fetch).mockResolvedValue(json({ id: 555 }));
    const client = new QomonHttpClient({ apiKey: "key-123", baseUrl: "https://incoming.qomon.app" });

    await client.updateSupportLevel(555, 9);

    expect(fetch).toHaveBeenCalledWith(
      "https://incoming.qomon.app/v1/contacts/555",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ status: [{ id: 9 }] }),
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
