"use client";

import { FormEvent, useEffect, useState } from "react";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

interface FeedbackFormProps {
  onSubmit: (input: {
    outcome: string;
    notes: string;
    supportLevel: string;
    updateNeeded: boolean;
    updateNeededNotes: string;
  }) => Promise<void>;
  // Fields can be filled in while the call is still in progress, but
  // submission is blocked until the call has actually ended so we never
  // reset the dialer out from under a still-connected browser call.
  canSubmit?: boolean;
  dictionary?: Dictionary;
}

export function FeedbackForm({
  onSubmit,
  canSubmit = true,
  dictionary = getDictionary(DEFAULT_LOCALE),
}: FeedbackFormProps) {
  const strings = dictionary.feedbackForm;
  const OUTCOME_OPTIONS: { value: string; label: string }[] = [
    { value: "reached", label: strings.outcomeOptions.reached },
    { value: "voicemail", label: strings.outcomeOptions.voicemail },
    { value: "no_answer", label: strings.outcomeOptions.noAnswer },
    { value: "wrong_number", label: strings.outcomeOptions.wrongNumber },
    { value: "do_not_call", label: strings.outcomeOptions.doNotCall },
  ];
  const [outcome, setOutcome] = useState("");
  const [notes, setNotes] = useState("");
  const [supportLevel, setSupportLevel] = useState("");
  const [supportLevelOptions, setSupportLevelOptions] = useState<string[]>([]);
  const [updateNeeded, setUpdateNeeded] = useState(false);
  const [updateNeededNotes, setUpdateNeededNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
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
  }, []);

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
      await onSubmit({ outcome, notes, supportLevel, updateNeeded, updateNeededNotes });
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
          {OUTCOME_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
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
      {updateNeeded ? (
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
      <div className="field-group">
        <label htmlFor="notes">{strings.notesLabel}</label>
        <textarea
          id="notes"
          name="notes"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
      </div>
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
