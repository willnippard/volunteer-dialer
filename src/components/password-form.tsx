"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

export function PasswordForm({ dictionary = getDictionary(DEFAULT_LOCALE) }: { dictionary?: Dictionary }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const strings = dictionary.passwordForm;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    if (!name.trim()) {
      setError(strings.errors.nameRequired);
      return;
    }
    if (!password) {
      setError(strings.errors.passwordRequired);
      return;
    }

    setPending(true);
    setError(null);

    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, name: name.trim() }),
      });

      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || strings.errors.incorrectPassword);
      }

      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : strings.errors.signInFailed);
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <span className="field-label-row">
          <label htmlFor="name">{strings.nameLabel}</label>
          <span className="field-hint" id="name-hint">
            {strings.nameHint}
          </span>
        </span>
        <input
          id="name"
          name="name"
          type="text"
          autoComplete="name"
          value={name}
          aria-describedby="name-hint"
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
        />
      </div>
      <div className="field-group">
        <label htmlFor="password">{strings.passwordLabel}</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          aria-describedby={error ? "password-error" : undefined}
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setPassword(event.target.value);
            setError(null);
          }}
        />
        {error ? (
          <p id="password-error" className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? strings.signingInButton : strings.signInButton}
      </button>
    </form>
  );
}
