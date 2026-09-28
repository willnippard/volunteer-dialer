import { getQomonConfig } from "@/lib/config";

export interface QomonLogInteractionInput {
  outcome: string;
  notes: string | null;
  volunteerName: string;
  occurredAt: Date;
  tagIds: number[];
  // Defaults to an outgoing call, which is what the dialer logs. A door
  // check-in passes its own type so it isn't filed as a phone call; sub_type
  // is dropped in that case, since "outgoing" only means something for a call.
  type?: string;
}

export interface QomonSupportLevelOption {
  id: number;
  label: string;
}

export interface QomonClient {
  logInteraction(qomonContactId: number, input: QomonLogInteractionInput): Promise<void>;
  updateSupportLevel(qomonContactId: number, qomonOptionId: number): Promise<void>;
  listSupportLevels(): Promise<QomonSupportLevelOption[]>;
  findOrCreateTag(label: string): Promise<{ id: number }>;
}

export class QomonApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "QomonApiError";
  }
}

interface QomonHttpClientOptions {
  apiKey: string;
  baseUrl: string;
}

export class QomonHttpClient implements QomonClient {
  constructor(private readonly options: QomonHttpClientOptions) {}

  private async request(path: string, init: RequestInit): Promise<unknown> {
    const response = await fetch(`${this.options.baseUrl}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.options.apiKey}`,
        "Content-Type": "application/json",
        ...init.headers,
      },
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new QomonApiError(
        `Qomon request to ${path} failed: ${body || response.statusText}`,
        response.status,
      );
    }
    if (response.status === 204) return null;
    return response.json().catch(() => null);
  }

  async logInteraction(qomonContactId: number, input: QomonLogInteractionInput): Promise<void> {
    await this.request(`/v1/contacts/${qomonContactId}/interactions`, {
      method: "POST",
      body: JSON.stringify({
        ...(input.type ? { type: input.type } : { type: "call", sub_type: "outgoing" }),
        date_of_event: input.occurredAt.toISOString(),
        title: input.outcome,
        comments: `Volunteer: ${input.volunteerName}\n\n${input.notes || ""}`.trim(),
        tags: input.tagIds.map((id) => ({ id })),
      }),
    });
  }

  async updateSupportLevel(qomonContactId: number, qomonOptionId: number): Promise<void> {
    // Body shape follows Qomon's contact-write schema documented for the
    // upsert endpoint; the by-ID PATCH endpoint's own schema page wasn't
    // fetched in detail during design — verify against a live account
    // before first production use (spec §13).
    await this.request(`/v1/contacts/${qomonContactId}`, {
      method: "PATCH",
      body: JSON.stringify({
        status: [{ id: qomonOptionId }],
      }),
    });
  }

  async listSupportLevels(): Promise<QomonSupportLevelOption[]> {
    // Confirmed against a live account (spec §13 follow-up): the endpoint
    // returns the form definition(s) wrapped in a status/data envelope, not
    // a flat list of options -- the actual selectable options are each
    // form's `refvalues`.
    const response = (await this.request("/v1/forms/type/level_of_support", {
      method: "GET",
    })) as {
      data?: { forms?: { refvalues?: { id: number; label: string }[] }[] };
    } | null;
    const forms = response?.data?.forms || [];
    return forms.flatMap((form) =>
      (form.refvalues || []).map((option) => ({ id: option.id, label: option.label })),
    );
  }

  async findOrCreateTag(label: string): Promise<{ id: number }> {
    // Exact path/shape for list/create interaction tags wasn't confirmed
    // against Qomon's live docs during design — verify before first
    // production use (spec §13).
    const existing = (await this.request("/v1/interactions/tags", { method: "GET" })) as
      | { id: number; name: string }[]
      | null;
    const match = (existing || []).find((tag) => tag.name === label);
    if (match) return { id: match.id };

    const created = (await this.request("/v1/interactions/tags", {
      method: "POST",
      body: JSON.stringify({ name: label }),
    })) as { id: number };
    return { id: created.id };
  }
}

export function createQomonClient(): QomonClient {
  const { qomonApiKey, qomonApiBaseUrl } = getQomonConfig();
  return new QomonHttpClient({ apiKey: qomonApiKey, baseUrl: qomonApiBaseUrl });
}
