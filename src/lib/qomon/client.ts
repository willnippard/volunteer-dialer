import { getQomonCredentials } from "@/lib/organizations/credentials";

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
  formId: number;
  value: string;
}

// What Qomon needs to set a contact's level of support: the
// level-of-support form's id and the chosen option's technical value
// (e.g. "undecided"), not the option's numeric id.
export interface QomonSupportLevelTarget {
  formId: number;
  value: string;
}

export interface QomonClient {
  logInteraction(qomonContactId: number, input: QomonLogInteractionInput): Promise<void>;
  updateSupportLevel(qomonContactId: number, target: QomonSupportLevelTarget): Promise<void>;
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

  async updateSupportLevel(qomonContactId: number, target: QomonSupportLevelTarget): Promise<void> {
    // Upsert, never PATCH. On incoming.qomon.app the contact resource is
    // unversioned (/contacts/{id}; /v1/contacts/{id} 404s), and PATCH
    // /contacts/{id} is a full replacement that clears every field left out
    // of the body. Verified against a live account on a throwaway contact:
    // this upsert sets only the level of support, replaces any previous
    // level (the form is a radio), and leaves name, phone, address and tags
    // untouched. Qomon applies it asynchronously and answers 202.
    await this.request("/contacts/upsert", {
      method: "POST",
      body: JSON.stringify({
        kind: "contact",
        data: { id: qomonContactId, status: [{ id: target.formId, value: target.value }] },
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
      data?: { forms?: { id: number; refvalues?: { id: number; label: string; value: string }[] }[] };
    } | null;
    const forms = response?.data?.forms || [];
    return forms.flatMap((form) =>
      (form.refvalues || []).map((option) => ({
        id: option.id,
        label: option.label,
        formId: form.id,
        value: option.value,
      })),
    );
  }

  async findOrCreateTag(label: string): Promise<{ id: number }> {
    // Confirmed in production: every outcome tag in qomon_interaction_tags
    // was resolved through this path, and interactions carrying them sync.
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

// Each organization talks to its own Qomon account. Null when the
// organization has no Qomon key yet: its interactions are kept and wait for
// one rather than going anywhere else.
export async function createQomonClient(orgId: string): Promise<QomonClient | null> {
  const credentials = await getQomonCredentials(orgId);
  return credentials ? new QomonHttpClient({ apiKey: credentials.apiKey, baseUrl: credentials.baseUrl }) : null;
}
