"use client";

import { FormEvent, useState } from "react";
import { CallScriptContent } from "@/phonebank/components/call-script";
import { CallScriptEditor } from "@/phonebank/components/call-script-editor";

export function CampaignScriptForm({
  campaignId,
  callScript,
}: {
  campaignId: string;
  callScript: string;
}) {
  const [value, setValue] = useState(callScript);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    setPending(true);
    setError(null);
    setSuccess(false);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ callScript: value }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not save the call script.");
      }
      setSuccess(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the call script.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="script-form" noValidate onSubmit={handleSubmit}>
      <div className="script-form__panes">
        <div className="script-form__pane">
          <h3 id="campaign-script-label">Script</h3>
          <CallScriptEditor
            script={callScript}
            labelledBy="campaign-script-label"
            onChange={(markdown) => {
              setValue(markdown);
              setError(null);
              setSuccess(false);
            }}
          />
        </div>
        <section className="script-form__pane" aria-labelledby="campaign-script-preview-label">
          <h3 id="campaign-script-preview-label">What volunteers see</h3>
          {/* Focusable so the keyboard can scroll it. */}
          <div className="call-script script-form__preview" tabIndex={0}>
            <CallScriptContent script={value} />
          </div>
        </section>
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {success ? <p className="form-message">Call script saved.</p> : null}
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Saving" : "Save call script"}
      </button>
    </form>
  );
}
