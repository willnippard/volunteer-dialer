"use client";

import { FormEvent, useEffect, useState } from "react";

interface FeedbackFormProps {
  onSubmit: (input: { outcome: string; notes: string; supportLevel: string }) => Promise<void>;
}

const OUTCOME_OPTIONS: { value: string; label: string }[] = [
  { value: "reached", label: "Reached" },
  { value: "voicemail", label: "Left voicemail" },
  { value: "no_answer", label: "No answer" },
  { value: "wrong_number", label: "Wrong number" },
  { value: "do_not_call", label: "Do not call" },
];

export function FeedbackForm({ onSubmit }: FeedbackFormProps) {
  const [outcome, setOutcome] = useState("");
  const [notes, setNotes] = useState("");
  const [supportLevel, setSupportLevel] = useState("");
  const [supportLevelOptions, setSupportLevelOptions] = useState<string[]>([]);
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
    if (!outcome) {
      setError("Choose an outcome before submitting.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit({ outcome, notes, supportLevel });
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
      <div className="field-group">
        <label htmlFor="notes">Notes</label>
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
      <button className="button button--primary" type="submit" disabled={submitting}>
        {submitting ? "Submitting" : "Submit and continue"}
      </button>
    </form>
  );
}
