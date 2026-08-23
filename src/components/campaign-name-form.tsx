"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export function CampaignNameForm({ campaignId, name }: { campaignId: string; name: string }) {
  const router = useRouter();
  const [value, setValue] = useState(name);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!value.trim()) {
      setError("Enter a campaign name.");
      return;
    }

    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: value.trim() }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not rename the campaign.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not rename the campaign.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="campaign-name-input">Name</label>
        <input
          id="campaign-name-input"
          name="campaign-name-input"
          type="text"
          value={value}
          aria-describedby={error ? "campaign-name-error" : undefined}
          aria-invalid={Boolean(error)}
          onChange={(event) => {
            setValue(event.target.value);
            setError(null);
          }}
        />
        {error ? (
          <p id="campaign-name-error" className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Saving" : "Save name"}
      </button>
    </form>
  );
}
