"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CampaignVoicemailConditionFields,
  FIELD_LABELS,
  type MatchField,
  type MatchOperator,
} from "@/phonebank/components/campaign-voicemail-condition-fields";
import { voicemailFileError } from "@/phonebank/lib/campaigns/voicemail-file";

export interface VoicemailListItem {
  id: string;
  label: string;
  position: number;
  matchField: MatchField | null;
  matchOperator: MatchOperator | null;
  matchValues: string[] | null;
  hasAudio: boolean;
}

// A row's edit form has its own field/operator/selected, separate from the
// always-rendered Add form's. Sharing one set of state between the two would
// mean opening an edit silently overwrites whatever the admin had typed into
// Add, and the two forms would render against the same variables while both
// are on screen.
interface EditDraft {
  id: string;
  field: MatchField | "";
  operator: MatchOperator;
  selected: string[];
}

// An error is scoped to whichever control raised it -- "add" for the Add
// form, or a voicemail id for that row's Replace/Move/Edit/Delete -- so it
// renders next to the action that failed rather than in one place shared by
// every mutation on the page.
interface ScopedError {
  scope: string;
  message: string;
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
  const [operator, setOperator] = useState<MatchOperator>("in");
  const [selected, setSelected] = useState<string[]>([]);
  const [label, setLabel] = useState("");
  const [file, setFile] = useState<File | null>(null);
  // Bumped to remount the file input, the only way to clear it.
  const [fileInputKey, setFileInputKey] = useState(0);
  const [editDraft, setEditDraft] = useState<EditDraft | null>(null);
  // The recording whose "are you sure?" is showing.
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ScopedError | null>(null);

  // handleCreate's own reset (below) uses the `hasDefault` closed over when it
  // was defined, which is still stale at that point -- router.refresh() hasn't
  // landed the new props yet. So after creating a campaign's first (default)
  // recording, `field` was left at "" while `hasDefault` flips to true on the
  // next render, removing the "" (Everyone else) option and leaving the select
  // blank. Adjusting it here, during render and keyed on the actual
  // transition (the pattern React recommends over an effect for this), fixes
  // that without touching `field` on renders where `hasDefault` hasn't
  // changed -- in particular, it must not clobber a value the admin picked
  // mid-edit.
  const [prevHasDefault, setPrevHasDefault] = useState(hasDefault);
  if (hasDefault !== prevHasDefault) {
    setPrevHasDefault(hasDefault);
    setField(hasDefault ? "member_status" : "");
    setSelected([]);
  }

  // The default is where unmatched contacts land, so it always renders last
  // regardless of its stored position -- which carries no meaning for
  // selection.
  const ordered = [
    ...voicemails.filter((item) => item.matchField !== null).sort((a, b) => a.position - b.position),
    ...voicemails.filter((item) => item.matchField === null),
  ];

  async function send(url: string, init: RequestInit, failure: string, scope: string): Promise<boolean> {
    if (pending) return false;
    setError(null);
    setPending(true);
    try {
      const response = await fetch(url, init);
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || failure);
      }
      router.refresh();
      return true;
    } catch (caught) {
      setError({ scope, message: caught instanceof Error ? caught.message : failure });
      return false;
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
      item.id,
    );
  }

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file) {
      setError({ scope: "add", message: "Choose an MP3 file first." });
      return;
    }
    const problem = voicemailFileError(file);
    if (problem) {
      setError({ scope: "add", message: problem });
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
    const ok = await send(
      `/api/admin/campaigns/${campaignId}/voicemails`,
      { method: "POST", body },
      "Could not add the recording.",
      "add",
    );
    // On failure, keep everything the admin entered so they can try again.
    if (!ok) return;
    setLabel("");
    setFileInputKey((key) => key + 1);
    setFile(null);
    setSelected([]);
    setField(hasDefault ? "member_status" : "");
  }

  async function handleEdit(event: FormEvent<HTMLFormElement>, item: VoicemailListItem, draft: EditDraft) {
    event.preventDefault();
    const body = new FormData();
    body.set("matchField", draft.field);
    body.set("matchOperator", draft.operator);
    body.set("matchValues", JSON.stringify(draft.selected));
    const ok = await send(
      `/api/admin/campaigns/${campaignId}/voicemails/${item.id}`,
      { method: "PATCH", body },
      "Could not update the rule.",
      item.id,
    );
    // Only close the form on success -- on failure the admin's edits and the
    // error explaining why stay on screen together, in the same row.
    if (ok) setEditDraft(null);
  }

  async function handleDelete(item: VoicemailListItem) {
    await send(
      `/api/admin/campaigns/${campaignId}/voicemails/${item.id}`,
      { method: "DELETE" },
      "Could not delete the recording.",
      item.id,
    );
    setConfirmingDelete(null);
  }

  function cancelDelete(item: VoicemailListItem) {
    setConfirmingDelete(null);
    // The Cancel button is about to disappear, and keyboard focus with it.
    document.getElementById(`delete-${item.id}`)?.focus();
  }

  async function handleReplace(item: VoicemailListItem, replacement: File) {
    const problem = voicemailFileError(replacement);
    if (problem) {
      setError({ scope: item.id, message: problem });
      return;
    }
    const body = new FormData();
    body.set("file", replacement);
    await send(
      `/api/admin/campaigns/${campaignId}/voicemails/${item.id}`,
      { method: "PATCH", body },
      "Could not replace the MP3.",
      item.id,
    );
  }

  return (
    <div className="campaign-voicemails">
      {ordered.map((item) => (
        <div className="campaign-voicemail-row" key={item.id}>
          <h3>{item.label}</h3>
          <p>{describeCondition(item)}</p>
          {item.hasAudio ? null : <p className="field-error">No MP3 uploaded</p>}

          <div className="field-group">
            <label htmlFor={`replace-${item.id}`}>Replace MP3</label>
            <input
              id={`replace-${item.id}`}
              aria-label={`Replace MP3: ${item.label}`}
              type="file"
              accept="audio/mpeg"
              disabled={pending}
              onChange={(event) => {
                const replacement = event.target.files?.[0];
                // Cleared so choosing the same file again, after a failure, still counts as a change.
                event.target.value = "";
                if (replacement) void handleReplace(item, replacement);
              }}
            />
          </div>

          <div className="campaign-voicemail-actions">
            {item.matchField === null ? null : (
              <>
                <button
                  type="button"
                  className="button"
                  aria-label={`Move up: ${item.label}`}
                  disabled={pending}
                  onClick={() => move(item, "up")}
                >
                  Move up
                </button>
                <button
                  type="button"
                  className="button"
                  aria-label={`Move down: ${item.label}`}
                  disabled={pending}
                  onClick={() => move(item, "down")}
                >
                  Move down
                </button>
                <button
                  type="button"
                  className="button"
                  aria-label={`Edit rule: ${item.label}`}
                  disabled={pending}
                  onClick={() =>
                    setEditDraft((prev) =>
                      prev && prev.id === item.id
                        ? null
                        : {
                            id: item.id,
                            field: item.matchField as MatchField,
                            operator: item.matchOperator || "in",
                            selected: item.matchValues || [],
                          },
                    )
                  }
                >
                  Edit rule
                </button>
              </>
            )}

            <button
              type="button"
              className="button"
              id={`delete-${item.id}`}
              aria-label={`Delete: ${item.label}`}
              disabled={pending}
              aria-expanded={confirmingDelete === item.id}
              onClick={() => setConfirmingDelete((current) => (current === item.id ? null : item.id))}
            >
              Delete
            </button>
          </div>

          {confirmingDelete === item.id ? (
            <div role="alert">
              <p>{`Delete ${item.label} and its MP3? This can't be undone.`}</p>
              <div className="campaign-voicemail-actions">
                <button
                  type="button"
                  className="button button--danger"
                  disabled={pending}
                  onClick={() => handleDelete(item)}
                >
                  {`Yes, delete ${item.label}`}
                </button>
                <button type="button" className="button" disabled={pending} onClick={() => cancelDelete(item)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : null}

          {error && error.scope === item.id ? (
            <p className="field-error" role="alert">
              {error.message}
            </p>
          ) : null}

          {editDraft && editDraft.id === item.id ? (
            <form className="sign-in-form" noValidate onSubmit={(event) => handleEdit(event, item, editDraft)}>
              <CampaignVoicemailConditionFields
                idPrefix={`edit-${item.id}`}
                field={editDraft.field}
                operator={editDraft.operator}
                selected={editDraft.selected}
                fieldValues={fieldValues}
                allowDefault={false}
                onFieldChange={(nextField) =>
                  setEditDraft((prev) => (prev ? { ...prev, field: nextField } : prev))
                }
                onOperatorChange={(nextOperator) =>
                  setEditDraft((prev) => (prev ? { ...prev, operator: nextOperator } : prev))
                }
                onSelectedChange={(nextSelected) =>
                  setEditDraft((prev) => (prev ? { ...prev, selected: nextSelected } : prev))
                }
              />
              <button className="button button--primary" type="submit" disabled={pending}>
                {pending ? "Saving" : "Save rule"}
              </button>
            </form>
          ) : null}
        </div>
      ))}

      {/* Out of the way once there's a recording to show instead. */}
      <details className="campaign-voicemail-add" open={voicemails.length === 0}>
        <summary>
          <h3>Add a recording</h3>
        </summary>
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
              key={fileInputKey}
              id="voicemail-file"
              type="file"
              accept="audio/mpeg"
              onChange={(event) => setFile(event.target.files?.[0] || null)}
            />
          </div>

          {error && error.scope === "add" ? (
            <p className="field-error" role="alert">
              {error.message}
            </p>
          ) : null}

          <button className="button button--primary" type="submit" disabled={pending}>
            {pending ? "Saving" : "Add recording"}
          </button>
        </form>
      </details>
    </div>
  );
}
