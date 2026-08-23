"use client";

import { FormEvent, useState } from "react";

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
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="campaign-script-input">Markdown</label>
        <textarea
          id="campaign-script-input"
          name="campaign-script-input"
          rows={12}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
            setSuccess(false);
          }}
        />
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        {success ? <p className="form-message">Call script saved.</p> : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Saving" : "Save call script"}
      </button>
    </form>
  );
}
