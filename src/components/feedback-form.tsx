"use client";

import { FormEvent, useEffect, useState } from "react";
import { DEFAULT_FORM_CONFIG, type CampaignFormConfig, type CustomField } from "@/lib/campaigns/form-config";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

export type CustomAnswerValue = boolean | string | string[];

interface FeedbackFormProps {
  onSubmit: (input: {
    outcome: string;
    notes: string;
    supportLevel: string;
    updateNeeded: boolean;
    updateNeededNotes: string;
    customAnswers: Array<{ fieldId: string; value: CustomAnswerValue }>;
  }) => Promise<void>;
  // Fields can be filled in while the call is still in progress, but
  // submission is blocked until the call has actually ended so we never
  // reset the dialer out from under a still-connected browser call.
  canSubmit?: boolean;
  dictionary?: Dictionary;
  formConfig?: CampaignFormConfig;
}

function defaultValueForField(field: CustomField): CustomAnswerValue {
  if (field.type === "checkbox") return false;
  if (field.type === "multi_select") return [];
  return "";
}

export function FeedbackForm({
  onSubmit,
  canSubmit = true,
  dictionary = getDictionary(DEFAULT_LOCALE),
  formConfig = DEFAULT_FORM_CONFIG,
}: FeedbackFormProps) {
  const strings = dictionary.feedbackForm;
  const [outcome, setOutcome] = useState("");
  const [notes, setNotes] = useState("");
  const [supportLevel, setSupportLevel] = useState("");
  const [supportLevelOptions, setSupportLevelOptions] = useState<string[]>([]);
  const [updateNeeded, setUpdateNeeded] = useState(false);
  const [updateNeededNotes, setUpdateNeededNotes] = useState("");
  const [customValues, setCustomValues] = useState<Record<string, CustomAnswerValue>>(() =>
    Object.fromEntries(formConfig.customFields.map((field) => [field.id, defaultValueForField(field)])),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!formConfig.showSupportLevel) return;
    let cancelled = false;
    fetch("/api/contacts/support-levels")
      .then((response) => response.json())
      .then((result: { labels?: string[] }) => {
        if (!cancelled) setSupportLevelOptions(result.labels || []);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [formConfig.showSupportLevel]);

  function setCustomValue(fieldId: string, value: CustomAnswerValue) {
    setCustomValues((current) => ({ ...current, [fieldId]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    if (!canSubmit) {
      setError(strings.errors.finishCallFirst);
      return;
    }
    if (!outcome) {
      setError(strings.errors.chooseOutcomeFirst);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        outcome,
        notes,
        supportLevel,
        updateNeeded,
        updateNeededNotes,
        customAnswers: formConfig.customFields.map((field) => ({
          fieldId: field.id,
          value: customValues[field.id],
        })),
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : strings.errors.couldNotSubmit);
      setSubmitting(false);
    }
  }

  return (
    <form className="feedback-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="outcome">{strings.outcomeLabel}</label>
        <select
          id="outcome"
          name="outcome"
          value={outcome}
          onChange={(event) => {
            setOutcome(event.target.value);
            setError(null);
          }}
        >
          <option value="">{strings.chooseOutcomeOption}</option>
          {formConfig.outcomeOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      {formConfig.showSupportLevel ? (
        <div className="field-group">
          <label htmlFor="support-level">{strings.supportLevelLabel}</label>
          <select
            id="support-level"
            name="support-level"
            value={supportLevel}
            onChange={(event) => setSupportLevel(event.target.value)}
          >
            <option value="">{strings.notAssessedOption}</option>
            {supportLevelOptions.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {formConfig.showUpdateNeeded ? (
        <div className="field-group checkbox-field">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={updateNeeded}
              onChange={(event) => setUpdateNeeded(event.target.checked)}
            />
            {strings.updateNeededLabel}
          </label>
          <p className="field-hint">{strings.updateNeededHint}</p>
        </div>
      ) : null}
      {formConfig.showUpdateNeeded && updateNeeded ? (
        <div className="field-group">
          <label htmlFor="update-needed-notes">{strings.updateNeededNotesLabel}</label>
          <textarea
            id="update-needed-notes"
            name="update-needed-notes"
            value={updateNeededNotes}
            onChange={(event) => setUpdateNeededNotes(event.target.value)}
          />
        </div>
      ) : null}
      {formConfig.showNotes ? (
        <div className="field-group">
          <label htmlFor="notes">{strings.notesLabel}</label>
          <textarea id="notes" name="notes" value={notes} onChange={(event) => setNotes(event.target.value)} />
        </div>
      ) : null}
      {formConfig.customFields.map((field) => (
        <div className="field-group" key={field.id}>
          {field.type === "checkbox" ? (
            <label className="checkbox-label">
              <input
                type="checkbox"
                checked={Boolean(customValues[field.id])}
                onChange={(event) => setCustomValue(field.id, event.target.checked)}
              />
              {field.label}
            </label>
          ) : field.type === "text" ? (
            <>
              <label htmlFor={`custom-${field.id}`}>{field.label}</label>
              <textarea
                id={`custom-${field.id}`}
                value={(customValues[field.id] as string) || ""}
                onChange={(event) => setCustomValue(field.id, event.target.value)}
              />
            </>
          ) : field.type === "single_select" ? (
            <fieldset>
              <legend>{field.label}</legend>
              {(field.options || []).map((option) => (
                <label className="checkbox-label" key={option}>
                  <input
                    type="radio"
                    name={`custom-${field.id}`}
                    checked={customValues[field.id] === option}
                    onChange={() => setCustomValue(field.id, option)}
                  />
                  {option}
                </label>
              ))}
            </fieldset>
          ) : (
            <fieldset>
              <legend>{field.label}</legend>
              {(field.options || []).map((option) => {
                const selected = (customValues[field.id] as string[]) || [];
                return (
                  <label className="checkbox-label" key={option}>
                    <input
                      type="checkbox"
                      checked={selected.includes(option)}
                      onChange={(event) =>
                        setCustomValue(
                          field.id,
                          event.target.checked
                            ? [...selected, option]
                            : selected.filter((value) => value !== option),
                        )
                      }
                    />
                    {option}
                  </label>
                );
              })}
            </fieldset>
          )}
        </div>
      ))}
      {error ? (
        <p className="call-error" role="alert">
          {error}
        </p>
      ) : null}
      {!canSubmit && !error ? <p className="form-message">{strings.availableOnceEnded}</p> : null}
      <button className="button button--primary" type="submit" disabled={submitting || !canSubmit}>
        {submitting ? strings.submittingButton : strings.submitButton}
      </button>
    </form>
  );
}
