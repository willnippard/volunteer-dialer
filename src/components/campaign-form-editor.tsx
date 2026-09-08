"use client";

import { FormEvent, useRef, useState } from "react";
import {
  deriveOutcomeValue,
  isValidFormConfig,
  type CampaignFormConfig,
  type CustomField,
  type CustomFieldType,
  type OutcomeOption,
} from "@/lib/campaigns/form-config";

const CUSTOM_FIELD_TYPE_LABELS: Record<CustomFieldType, string> = {
  checkbox: "Yes/No",
  single_select: "Single choice",
  multi_select: "Multiple choice",
  text: "Free text",
};

function move<T>(items: T[], index: number, delta: number): T[] {
  const target = index + delta;
  if (target < 0 || target >= items.length) return items;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export function CampaignFormEditor({
  campaignId,
  formConfig,
}: {
  campaignId: string;
  formConfig: CampaignFormConfig;
}) {
  const [config, setConfig] = useState<CampaignFormConfig>(formConfig);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  // Outcome values already saved on the server must stay put -- Qomon sync
  // looks up a call's recorded outcome against the *current* form config, so
  // renaming a persisted option out from under it would orphan past calls.
  // A row added this session has no such history, so its placeholder value
  // gets replaced with a clean slug of its final label right before saving.
  // This is a ref (not state) because it must be updated in place after a
  // successful save without triggering a render, and nothing in the render
  // output reads it directly.
  const persistedOutcomeValues = useRef(new Set(formConfig.outcomeOptions.map((option) => option.value)));

  function clearStatus() {
    setError(null);
    setSuccess(false);
  }

  function addOutcomeOption() {
    clearStatus();
    setConfig((current) => ({
      ...current,
      outcomeOptions: [
        ...current.outcomeOptions,
        { value: deriveOutcomeValue("New outcome", current.outcomeOptions), label: "", qomonTag: "" },
      ],
    }));
  }

  function updateOutcomeOption(index: number, patch: Partial<Pick<OutcomeOption, "label" | "qomonTag">>) {
    clearStatus();
    setConfig((current) => ({
      ...current,
      outcomeOptions: current.outcomeOptions.map((option, i) => (i === index ? { ...option, ...patch } : option)),
    }));
  }

  function removeOutcomeOption(index: number) {
    clearStatus();
    setConfig((current) => ({
      ...current,
      outcomeOptions: current.outcomeOptions.filter((_, i) => i !== index),
    }));
  }

  function moveOutcomeOption(index: number, delta: number) {
    clearStatus();
    setConfig((current) => ({ ...current, outcomeOptions: move(current.outcomeOptions, index, delta) }));
  }

  function addCustomField() {
    clearStatus();
    setConfig((current) => ({
      ...current,
      customFields: [
        ...current.customFields,
        { id: crypto.randomUUID(), type: "text", label: "", options: undefined },
      ],
    }));
  }

  function updateCustomField(index: number, patch: Partial<Omit<CustomField, "id">>) {
    clearStatus();
    setConfig((current) => ({
      ...current,
      customFields: current.customFields.map((field, i) => (i === index ? { ...field, ...patch } : field)),
    }));
  }

  function removeCustomField(index: number) {
    clearStatus();
    setConfig((current) => ({
      ...current,
      customFields: current.customFields.filter((_, i) => i !== index),
    }));
  }

  function moveCustomField(index: number, delta: number) {
    clearStatus();
    setConfig((current) => ({ ...current, customFields: move(current.customFields, index, delta) }));
  }

  const outcomeLabels = config.outcomeOptions.map((option) => option.label.trim().toLowerCase());
  const hasDuplicateOutcomeLabels = new Set(outcomeLabels).size !== outcomeLabels.length;
  const valid = isValidFormConfig(config) && !hasDuplicateOutcomeLabels;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !valid) return;
    setPending(true);
    clearStatus();
    try {
      // Dedupe each new option's derived value against every persisted
      // option (regardless of where it sits in the array) plus any new
      // options already finalized earlier in this loop -- checking only the
      // accumulated prefix would miss a persisted option that appears later
      // in the array, letting two options end up sharing a value.
      const persistedOptions = config.outcomeOptions.filter((option) => persistedOutcomeValues.current.has(option.value));
      const finalizedOutcomeOptions: OutcomeOption[] = [];
      for (const option of config.outcomeOptions) {
        finalizedOutcomeOptions.push(
          persistedOutcomeValues.current.has(option.value)
            ? option
            : { ...option, value: deriveOutcomeValue(option.label, [...persistedOptions, ...finalizedOutcomeOptions]) },
        );
      }
      const payload: CampaignFormConfig = { ...config, outcomeOptions: finalizedOutcomeOptions };
      const response = await fetch(`/api/admin/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ formConfig: payload }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not save the form.");
      }
      // Reflect what the server actually persisted so a second save in the
      // same session doesn't re-derive a value for an option that's no
      // longer new. Also protects against edits typed while this request
      // was in flight from being discarded -- the fieldset below disables
      // all inputs while `pending` is true, so `config` can't have changed
      // since `payload` was captured above.
      setConfig(payload);
      persistedOutcomeValues.current = new Set(payload.outcomeOptions.map((option) => option.value));
      setSuccess(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the form.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      {/* `display: contents` keeps these field groups as direct children of
          the form's grid layout while still letting `disabled` cascade to
          every control below, so in-flight edits can't race a save. */}
      <fieldset disabled={pending} style={{ display: "contents", border: 0, margin: 0, padding: 0 }}>
        <div className="field-group">
          <p className="eyebrow">Outcome options</p>
          {config.outcomeOptions.map((option, index) => (
            <div className="form-editor-row" key={option.value}>
              <input
                aria-label={`Outcome ${index + 1} label`}
                value={option.label}
                onChange={(event) => updateOutcomeOption(index, { label: event.target.value })}
              />
              <input
                aria-label={`Outcome ${index + 1} Qomon tag`}
                value={option.qomonTag}
                onChange={(event) => updateOutcomeOption(index, { qomonTag: event.target.value })}
              />
              <button type="button" onClick={() => moveOutcomeOption(index, -1)} disabled={index === 0}>
                ▲
              </button>
              <button
                type="button"
                onClick={() => moveOutcomeOption(index, 1)}
                disabled={index === config.outcomeOptions.length - 1}
              >
                ▼
              </button>
              <button type="button" onClick={() => removeOutcomeOption(index)}>
                Remove
              </button>
            </div>
          ))}
          <button type="button" className="button" onClick={addOutcomeOption}>
            Add outcome
          </button>
        </div>

        <div className="field-group checkbox-field">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={config.showSupportLevel}
              onChange={(event) => {
                clearStatus();
                setConfig((current) => ({ ...current, showSupportLevel: event.target.checked }));
              }}
            />
            Show support level
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={config.showUpdateNeeded}
              onChange={(event) => {
                clearStatus();
                setConfig((current) => ({ ...current, showUpdateNeeded: event.target.checked }));
              }}
            />
            Show update needed
          </label>
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={config.showNotes}
              onChange={(event) => {
                clearStatus();
                setConfig((current) => ({ ...current, showNotes: event.target.checked }));
              }}
            />
            Show notes
          </label>
        </div>

        <div className="field-group">
          <p className="eyebrow">Custom questions</p>
          {config.customFields.map((field, index) => (
            <div className="form-editor-row" key={field.id}>
              <select
                aria-label={`Question ${index + 1} type`}
                value={field.type}
                onChange={(event) => {
                  const type = event.target.value as CustomFieldType;
                  const needsOptions = type === "single_select" || type === "multi_select";
                  updateCustomField(index, { type, options: needsOptions ? field.options || ["", ""] : undefined });
                }}
              >
                {(Object.keys(CUSTOM_FIELD_TYPE_LABELS) as CustomFieldType[]).map((type) => (
                  <option key={type} value={type}>
                    {CUSTOM_FIELD_TYPE_LABELS[type]}
                  </option>
                ))}
              </select>
              <input
                aria-label={`Question ${index + 1} label`}
                value={field.label}
                onChange={(event) => updateCustomField(index, { label: event.target.value })}
              />
              {field.type === "single_select" || field.type === "multi_select" ? (
                <textarea
                  aria-label={`Question ${index + 1} options`}
                  value={(field.options || []).join("\n")}
                  onChange={(event) => updateCustomField(index, { options: event.target.value.split("\n") })}
                />
              ) : null}
              <button type="button" onClick={() => moveCustomField(index, -1)} disabled={index === 0}>
                ▲
              </button>
              <button
                type="button"
                onClick={() => moveCustomField(index, 1)}
                disabled={index === config.customFields.length - 1}
              >
                ▼
              </button>
              <button type="button" onClick={() => removeCustomField(index)}>
                Remove
              </button>
            </div>
          ))}
          <button type="button" className="button" onClick={addCustomField}>
            Add question
          </button>
        </div>
      </fieldset>

      {!valid ? (
        <p className="field-error" role="alert">
          Every outcome needs a label and Qomon tag, and every question needs a label (choice questions need at
          least two non-empty options), and no two outcomes can share the same label.
        </p>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {success ? <p className="form-message">Form saved.</p> : null}
      <button className="button button--primary" type="submit" disabled={pending || !valid}>
        {pending ? "Saving" : "Save form"}
      </button>
    </form>
  );
}
