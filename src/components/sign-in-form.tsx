"use client";

import { FormEvent, useState } from "react";

const GENERIC_MESSAGE = "If that address is approved, a sign-in link is on its way.";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function SignInForm() {
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    const normalizedEmail = email.trim().toLowerCase();
    if (!EMAIL_PATTERN.test(normalizedEmail)) {
      setError("Enter a complete email address.");
      setMessage(null);
      return;
    }

    setPending(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/magic-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: normalizedEmail }),
      });

      if (!response.ok) {
        throw new Error("Magic-link request failed");
      }

      setMessage(GENERIC_MESSAGE);
    } catch {
      setError("The sign-in email could not be sent. Check your connection and try again.");
      setMessage(null);
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="email">Email address</label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="email"
          inputMode="email"
          value={email}
          aria-describedby={error ? "email-error" : undefined}
          aria-invalid={Boolean(error)}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@example.ca"
        />
        {error ? (
          <p id="email-error" className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Sending sign-in link" : "Email me a sign-in link"}
      </button>
      {message ? (
        <p className="form-message" role="status">
          {message}
        </p>
      ) : null}
    </form>
  );
}
