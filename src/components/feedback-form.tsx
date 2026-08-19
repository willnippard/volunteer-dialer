"use client";

import { FormEvent, useEffect, useState } from "react";

interface FeedbackFormProps {
  onSubmit: (input: {
    outcome: string;
    notes: string;
    supportLevel: string;
    updateNeeded: boolean;
    updateNeededNotes: string;
    dataTeamNotes: string;
  }) => Promise<void>;
  // Fields can be filled in while the call is still in progress, but
  // submission is blocked until the call has actually ended so we never
  // reset the dialer out from under a still-connected browser call.
  canSubmit?: boolean;
}

const OUTCOME_OPTIONS: { value: string; label: string }[] = [
  { value: "reached", label: "Reached" },
  { value: "voicemail", label: "Left voicemail" },
  { value: "no_answer", label: "No answer" },
  { value: "wrong_number", label: "Wrong number" },
  { value: "do_not_call", label: "Do not call" },
];

export function FeedbackForm({ onSubmit, canSubmit = true }: FeedbackFormProps) {
  const [outcome, setOutcome] = useState("");
  const [notes, setNotes] = useState("");
  const [supportLevel, setSupportLevel] = useState("");
  const [supportLevelOptions, setSupportLevelOptions] = useState<string[]>([]);
  const [updateNeeded, setUpdateNeeded] = useState(false);
  const [updateNeededNotes, setUpdateNeededNotes] = useState("");
  const [dataTeamNotes, setDataTeamNotes] = useState("");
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
      setError("Finish the call before submitting feedback.");
      return;
    }
    if (!outcome) {
      setError("Choose an outcome before submitting.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({ outcome, notes, supportLevel, updateNeeded, updateNeededNotes, dataTeamNotes });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The feedback could not be submitted.");
      setSubmitting(false);
    }
  }

  return (
    <form className="feedback-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="outcome">Outcome</label>
        <select
          id="outcome"
          name="outcome"
          value={outcome}
          onChange={(event) => {
            setOutcome(event.target.value);
            setError(null);
          }}
        >
          <option value="">Choose an outcome</option>
          {OUTCOME_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div className="field-group">
        <label htmlFor="support-level">Support level</label>
        <select
          id="support-level"
          name="support-level"
          value={supportLevel}
          onChange={(event) => setSupportLevel(event.target.value)}
        >
          <option value="">Not assessed</option>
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
          Update needed
        </label>
        <p className="field-hint">Flag it if this contact&apos;s info needs fixing (number, address, name, etc.)</p>
      </div>
      {updateNeeded ? (
        <div className="field-group">
          <label htmlFor="update-needed-notes">What needs updating?</label>
          <textarea
            id="update-needed-notes"
            name="update-needed-notes"
            value={updateNeededNotes}
            onChange={(event) => setUpdateNeededNotes(event.target.value)}
          />
        </div>
      ) : null}
      <div className="field-group">
        <label htmlFor="notes">Notes on call</label>
        <textarea
          id="notes"
          name="notes"
          value={notes}
          onChange={(event) => setNotes(event.target.value)}
        />
      </div>
      <div className="field-group">
        <label htmlFor="data-team-notes">Notes for Data Team</label>
        <textarea
          id="data-team-notes"
          name="data-team-notes"
          value={dataTeamNotes}
          onChange={(event) => setDataTeamNotes(event.target.value)}
        />
      </div>
      {error ? (
        <p className="call-error" role="alert">
          {error}
        </p>
      ) : null}
      {!canSubmit && !error ? <p className="form-message">Available once the call ends.</p> : null}
      <button className="button button--primary" type="submit" disabled={submitting || !canSubmit}>
        {submitting ? "Submitting" : "Submit and continue"}
      </button>
    </form>
  );
}
