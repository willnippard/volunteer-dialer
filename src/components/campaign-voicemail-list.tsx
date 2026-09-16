"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CampaignVoicemailConditionFields,
  FIELD_LABELS,
  type MatchField,
} from "@/components/campaign-voicemail-condition-fields";

export interface VoicemailListItem {
  id: string;
  label: string;
  position: number;
  matchField: MatchField | null;
  matchOperator: "in" | "not_in" | null;
  matchValues: string[] | null;
  hasAudio: boolean;
}

function describeCondition(item: VoicemailListItem): string {
  if (!item.matchField || !item.matchOperator || !item.matchValues) return "Everyone else";
  const verb = item.matchOperator === "in" ? "is one of" : "is not one of";
  return `${FIELD_LABELS[item.matchField]} ${verb} ${item.matchValues.join(", ")}`;
}

export function CampaignVoicemailList({
  campaignId,
  voicemails,
  fieldValues,
}: {
  campaignId: string;
  voicemails: VoicemailListItem[];
  fieldValues: Record<MatchField, string[]>;
}) {
  const router = useRouter();
  const hasDefault = voicemails.some((item) => item.matchField === null);
  // When a default already exists the "Everyone else" option is hidden, so
  // the add form must not start on a value that has no matching <option>.
  const [field, setField] = useState<MatchField | "">(hasDefault ? "member_status" : "");
  const [operator, setOperator] = useState<"in" | "not_in">("in");
  const [selected, setSelected] = useState<string[]>([]);
  const [label, setLabel] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The default is where unmatched contacts land, so it always renders last
  // regardless of its stored position -- which carries no meaning for
  // selection.
  const ordered = [
    ...voicemails.filter((item) => item.matchField !== null).sort((a, b) => a.position - b.position),
    ...voicemails.filter((item) => item.matchField === null),
  ];

  async function send(url: string, init: RequestInit, failure: string) {
    if (pending) return;
    setError(null);
    setPending(true);
    try {
      const response = await fetch(url, init);
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || failure);
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : failure);
    } finally {
      setPending(false);
    }
  }

  function move(item: VoicemailListItem, direction: "up" | "down") {
    return send(
      `/api/admin/campaigns/${campaignId}/voicemails/${item.id}/move`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ direction }),
      },
      "Could not reorder the recording.",
    );
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setError("Choose an MP3 file first.");
      return;
    }
    const body = new FormData();
    body.set("label", label);
    body.set("file", file);
    if (field) {
      body.set("matchField", field);
      body.set("matchOperator", operator);
      body.set("matchValues", JSON.stringify(selected));
    }
    await send(
      `/api/admin/campaigns/${campaignId}/voicemails`,
      { method: "POST", body },
      "Could not add the recording.",
    );
    setLabel("");
    setFile(null);
    setSelected([]);
    setField(hasDefault ? "member_status" : "");
  }

  async function handleEdit(event: FormEvent<HTMLFormElement>, item: VoicemailListItem) {
    event.preventDefault();
    const body = new FormData();
    body.set("matchField", field);
    body.set("matchOperator", operator);
    body.set("matchValues", JSON.stringify(selected));
    await send(
      `/api/admin/campaigns/${campaignId}/voicemails/${item.id}`,
      { method: "PATCH", body },
      "Could not update the rule.",
    );
    setEditing(null);
  }

  async function handleReplace(item: VoicemailListItem, replacement: File) {
    const body = new FormData();
    body.set("file", replacement);
    await send(
      `/api/admin/campaigns/${campaignId}/voicemails/${item.id}`,
      { method: "PATCH", body },
      "Could not replace the MP3.",
    );
  }

  return (
    <div>
      {ordered.map((item) => (
        <div className="campaign-voicemail-row" key={item.id}>
          <h3>{item.label}</h3>
          <p>{describeCondition(item)}</p>
          {item.hasAudio ? null : <p className="field-error">No MP3 uploaded</p>}

          <div className="field-group">
            <label htmlFor={`replace-${item.id}`}>{`Replace MP3 for ${item.label}`}</label>
            <input
              id={`replace-${item.id}`}
              type="file"
              accept="audio/mpeg"
              onChange={(event) => {
                const replacement = event.target.files?.[0];
                if (replacement) void handleReplace(item, replacement);
              }}
            />
          </div>

          {item.matchField === null ? null : (
            <>
              <button type="button" className="button" disabled={pending} onClick={() => move(item, "up")}>
                {`Move ${item.label} up`}
              </button>
              <button type="button" className="button" disabled={pending} onClick={() => move(item, "down")}>
                {`Move ${item.label} down`}
              </button>
              <button
                type="button"
                className="button"
                disabled={pending}
                onClick={() => {
                  setEditing(editing === item.id ? null : item.id);
                  setField(item.matchField as MatchField);
                  setOperator(item.matchOperator || "in");
                  setSelected(item.matchValues || []);
                }}
              >
                {`Edit rule for ${item.label}`}
              </button>
            </>
          )}

          <button
            type="button"
            className="button"
            disabled={pending}
            onClick={() =>
              send(
                `/api/admin/campaigns/${campaignId}/voicemails/${item.id}`,
                { method: "DELETE" },
                "Could not delete the recording.",
              )
            }
          >
            {`Delete ${item.label}`}
          </button>

          {editing === item.id ? (
            <form className="sign-in-form" noValidate onSubmit={(event) => handleEdit(event, item)}>
              <CampaignVoicemailConditionFields
                idPrefix={`edit-${item.id}`}
                field={field}
                operator={operator}
                selected={selected}
                fieldValues={fieldValues}
                allowDefault={false}
                onFieldChange={setField}
                onOperatorChange={setOperator}
                onSelectedChange={setSelected}
              />
              <button className="button button--primary" type="submit" disabled={pending}>
                {pending ? "Saving" : "Save rule"}
              </button>
            </form>
          ) : null}
        </div>
      ))}

      <form className="sign-in-form" noValidate onSubmit={handleCreate}>
        <div className="field-group">
          <label htmlFor="voicemail-label">Name</label>
          <input id="voicemail-label" value={label} onChange={(event) => setLabel(event.target.value)} />
        </div>

        <CampaignVoicemailConditionFields
          idPrefix="voicemail"
          field={field}
          operator={operator}
          selected={selected}
          fieldValues={fieldValues}
          allowDefault={!hasDefault}
          onFieldChange={setField}
          onOperatorChange={setOperator}
          onSelectedChange={setSelected}
        />

        <div className="field-group">
          <label htmlFor="voicemail-file">MP3</label>
          <input
            id="voicemail-file"
            type="file"
            accept="audio/mpeg"
            onChange={(event) => setFile(event.target.files?.[0] || null)}
          />
        </div>

        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}

        <button className="button button--primary" type="submit" disabled={pending}>
          {pending ? "Saving" : "Add recording"}
        </button>
      </form>
    </div>
  );
}
