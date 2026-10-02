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
    callbackRequested: boolean;
    callbackDays: string[];
    callbackTimes: string[];
  }) => Promise<void>;
  // Fields can be filled in while the call is still in progress, but
  // submission is blocked until the call has actually ended so we never
  // reset the dialer out from under a still-connected browser call.
  canSubmit?: boolean;
  // Off for most campaigns. An unused field is one more thing between a
  // volunteer and the next call, so the whole section is opt-in per campaign.
  callbacksEnabled?: boolean;
  dictionary?: Dictionary;
}

function toggle(list: string[], value: string): string[] {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

export function FeedbackForm({
  onSubmit,
  canSubmit = true,
  callbacksEnabled = false,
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
  const CALLBACK_DAY_OPTIONS: { value: string; label: string }[] = [
    { value: "monday", label: strings.callbackDayOptions.monday },
    { value: "tuesday", label: strings.callbackDayOptions.tuesday },
    { value: "wednesday", label: strings.callbackDayOptions.wednesday },
    { value: "thursday", label: strings.callbackDayOptions.thursday },
    { value: "friday", label: strings.callbackDayOptions.friday },
    { value: "saturday", label: strings.callbackDayOptions.saturday },
    { value: "sunday", label: strings.callbackDayOptions.sunday },
  ];
  const CALLBACK_TIME_OPTIONS: { value: string; label: string }[] = [
    { value: "morning", label: strings.callbackTimeOptions.morning },
    { value: "afternoon", label: strings.callbackTimeOptions.afternoon },
    { value: "evening", label: strings.callbackTimeOptions.evening },
  ];
  const [outcome, setOutcome] = useState("");
  const [notes, setNotes] = useState("");
  const [supportLevel, setSupportLevel] = useState("");
  const [supportLevelOptions, setSupportLevelOptions] = useState<string[]>([]);
  const [updateNeeded, setUpdateNeeded] = useState(false);
  const [updateNeededNotes, setUpdateNeededNotes] = useState("");
  const [callbackRequested, setCallbackRequested] = useState(false);
  const [callbackAnyTime, setCallbackAnyTime] = useState(true);
  const [callbackDays, setCallbackDays] = useState<string[]>([]);
  const [callbackTimes, setCallbackTimes] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function handleCallbackRequestedChange(checked: boolean) {
    setCallbackRequested(checked);
    if (!checked) {
      // Reset the detail fields so a later re-check starts clean instead of
      // resurfacing a stale day/time selection from an earlier toggle.
      setCallbackAnyTime(true);
      setCallbackDays([]);
      setCallbackTimes([]);
    }
  }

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
    // `callbackRequested` can only be true if the section was rendered, but
    // gate on the campaign setting as well so a stale render can never submit
    // a callback for a campaign that does not collect them.
    const requiresSpecificWindow = callbacksEnabled && callbackRequested && !callbackAnyTime;
    if (requiresSpecificWindow && (callbackDays.length === 0 || callbackTimes.length === 0)) {
      setError(strings.errors.chooseCallbackWindow);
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
        callbackRequested: callbacksEnabled && callbackRequested,
        callbackDays: requiresSpecificWindow ? callbackDays : [],
        callbackTimes: requiresSpecificWindow ? callbackTimes : [],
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
      {callbacksEnabled ? (
        <div className="field-group checkbox-field">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={callbackRequested}
              onChange={(event) => handleCallbackRequestedChange(event.target.checked)}
            />
            {strings.callbackRequestedLabel}
          </label>
        </div>
      ) : null}
      {callbacksEnabled && callbackRequested ? (
        <div className="field-group">
          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={callbackAnyTime}
              onChange={(event) => setCallbackAnyTime(event.target.checked)}
            />
            {strings.callbackAnyTimeLabel}
          </label>
          {!callbackAnyTime ? (
            <>
              <div className="field-group">
                <p>{strings.callbackDaysLabel}</p>
                <div className="checkbox-row">
                  {CALLBACK_DAY_OPTIONS.map((option) => (
                    <label key={option.value} className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={callbackDays.includes(option.value)}
                        onChange={() => setCallbackDays((current) => toggle(current, option.value))}
                      />
                      {option.label}
                    </label>
                  ))}
                </div>
              </div>
              <div className="field-group">
                <p>{strings.callbackTimesLabel}</p>
                <div className="checkbox-row">
                  {CALLBACK_TIME_OPTIONS.map((option) => (
                    <label key={option.value} className="checkbox-label">
                      <input
                        type="checkbox"
                        checked={callbackTimes.includes(option.value)}
                        onChange={() => setCallbackTimes((current) => toggle(current, option.value))}
                      />
                      {option.label}
                    </label>
                  ))}
                </div>
              </div>
            </>
          ) : null}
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
