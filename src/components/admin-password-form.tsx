"use client";

import { FormEvent, useState } from "react";

const MIN_PASSWORD_LENGTH = 8;

export function AdminPasswordForm() {
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    if (!currentPassword) {
      setError("Enter your current password.");
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`New password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    setPending(true);
    setError(null);
    setSuccess(false);

    try {
      const response = await fetch("/api/admin/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });

      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not change the password.");
      }

      setCurrentPassword("");
      setNewPassword("");
      setSuccess(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not change the password.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="current-password">Current password</label>
        <input
          id="current-password"
          name="current-password"
          type="password"
          autoComplete="current-password"
          value={currentPassword}
          onChange={(event) => {
            setCurrentPassword(event.target.value);
            setError(null);
            setSuccess(false);
          }}
        />
      </div>
      <div className="field-group">
        <label htmlFor="new-password">New password</label>
        <input
          id="new-password"
          name="new-password"
          type="password"
          autoComplete="new-password"
          value={newPassword}
          aria-describedby={error ? "new-password-error" : undefined}
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setNewPassword(event.target.value);
            setError(null);
            setSuccess(false);
          }}
        />
        {error ? (
          <p id="new-password-error" className="field-error" role="alert">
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
