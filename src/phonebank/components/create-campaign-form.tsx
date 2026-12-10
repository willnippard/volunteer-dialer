"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

const MIN_PASSWORD_LENGTH = 8;

// Creates the campaign in the organization the admin is working in.
export function CreateCampaignForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [volunteerPassword, setVolunteerPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    if (!name.trim()) {
      setError("Enter a campaign name.");
      return;
    }
    if (volunteerPassword.length < MIN_PASSWORD_LENGTH) {
      setError(`Volunteer password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
      return;
    }

    setPending(true);
    setError(null);

    try {
      const response = await fetch("/api/admin/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: name.trim(), volunteerPassword }),
      });

      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not create the campaign.");
      }

      router.refresh();
      setName("");
      setVolunteerPassword("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create the campaign.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="campaign-name">Campaign name</label>
        <input
          id="campaign-name"
          name="campaign-name"
          type="text"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            setError(null);
          }}
        />
      </div>
      <div className="field-group">
        <label htmlFor="campaign-password">Volunteer password</label>
        <input
          id="campaign-password"
          name="campaign-password"
          type="password"
          value={volunteerPassword}
          aria-describedby={error ? "campaign-password-error" : undefined}
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setVolunteerPassword(event.target.value);
            setError(null);
          }}
        />
        {error ? (
          <p id="campaign-password-error" className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Creating" : "Create campaign"}
      </button>
    </form>
  );
}
