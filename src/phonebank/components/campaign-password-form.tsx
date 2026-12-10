"use client";

import { FormEvent, useState } from "react";

const MIN_PASSWORD_LENGTH = 8;

export function CampaignPasswordForm({ campaignId }: { campaignId: string }) {
  const [newPassword, setNewPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    setPending(true);
    setError(null);
    setSuccess(false);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not update the password.");
      }
      setNewPassword("");
      setSuccess(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not update the password.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="campaign-password-input">New volunteer password</label>
        <input
          id="campaign-password-input"
          name="campaign-password-input"
          type="password"
          value={newPassword}
          aria-describedby={error ? "campaign-password-input-error" : undefined}
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setNewPassword(event.target.value);
            setError(null);
            setSuccess(false);
          }}
        />
        {error ? (
          <p id="campaign-password-input-error" className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        {success ? <p className="form-message">Password updated.</p> : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Saving" : "Change password"}
      </button>
    </form>
  );
}
