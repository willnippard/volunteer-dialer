"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

/** The campaign's name as the page heading, with a button to rename it in place. */
export function CampaignTitle({
  campaignId,
  name,
  canEdit,
}: {
  campaignId: string;
  name: string;
  canEdit: boolean;
}) {
  const router = useRouter();
  // What's saved, so a rename shows at once rather than after the refresh.
  const [saved, setSaved] = useState(name);
  const [value, setValue] = useState(name);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Set once the form has closed, so focus goes back to the button that opened it.
  const [closed, setClosed] = useState(false);

  function close() {
    setEditing(false);
    setClosed(true);
    setError(null);
  }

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
      setSaved(value.trim());
      close();
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not rename the campaign.");
    } finally {
      setPending(false);
    }
  }

  if (!editing) {
    return (
      <div className="campaign-title">
        <h1 className="admin-title">{saved}</h1>
        {canEdit ? (
          <button
            type="button"
            className="text-button"
            aria-label="Edit name"
            autoFocus={closed}
            onClick={() => {
              setValue(saved);
              setEditing(true);
            }}
          >
            Edit
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <form className="campaign-title" noValidate onSubmit={handleSubmit}>
      <input
        aria-label="Campaign name"
        aria-describedby={error ? "campaign-name-error" : undefined}
        aria-invalid={Boolean(error)}
        autoFocus
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !pending) close();
        }}
      />
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Saving" : "Save"}
      </button>
      <button className="button" type="button" disabled={pending} onClick={close}>
        Cancel
      </button>
      {error ? (
        <p id="campaign-name-error" className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </form>
  );
}
