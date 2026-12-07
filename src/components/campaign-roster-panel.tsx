"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

interface RosterEntry {
  volunteerId: string;
  displayName: string;
}

const FAILURE = "That didn't work. Try again.";

async function send(url: string, method: string, body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || FAILURE);
  }
}

// Who works this campaign. In an open campaign the roster fills itself as
// volunteers sign in; requiring it means only the names here can sign in,
// picking their name from this list.
export function CampaignRosterPanel({
  campaignId,
  requireRoster,
  roster,
  organizationVolunteers,
}: {
  campaignId: string;
  requireRoster: boolean;
  roster: RosterEntry[];
  organizationVolunteers: RosterEntry[];
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const onRoster = new Set(roster.map((entry) => entry.volunteerId));
  const addable = organizationVolunteers.filter((volunteer) => !onRoster.has(volunteer.volunteerId));

  async function run(action: () => Promise<void>) {
    setPending(true);
    setError(null);
    try {
      await action();
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : FAILURE);
    } finally {
      setPending(false);
    }
  }

  function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !name.trim()) return;
    // A name picked from the suggestions adds that volunteer; anything else
    // adds (or finds) a volunteer by that name.
    const match = organizationVolunteers.find((volunteer) => volunteer.displayName === name.trim());
    void run(async () => {
      await send(
        `/api/admin/campaigns/${campaignId}/roster`,
        "POST",
        match ? { volunteerId: match.volunteerId } : { name },
      );
      setName("");
    });
  }

  return (
    <div className="field-group">
      <p>
        {requireRoster
          ? "Only volunteers on this roster can sign in. They pick their name from it."
          : "Open: anyone with the password can sign in, and signing in adds them here."}
      </p>
      <button
        className="button"
        type="button"
        disabled={pending}
        onClick={() => run(() => send(`/api/admin/campaigns/${campaignId}`, "PATCH", { requireRoster: !requireRoster }))}
      >
        {requireRoster ? "Let anyone with the password sign in" : "Only let the roster sign in"}
      </button>

      {roster.length > 0 ? (
        <ul className="roster-list">
          {roster.map((entry) => (
            <li key={entry.volunteerId}>
              {entry.displayName}
              <button
                className="link-button"
                type="button"
                disabled={pending}
                aria-label={`Remove ${entry.displayName} from the roster`}
                onClick={() => run(() => send(`/api/admin/campaigns/${campaignId}/roster/${entry.volunteerId}`, "DELETE"))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="field-hint">Nobody on the roster yet.</p>
      )}

      <form className="roster-add" noValidate onSubmit={handleAdd}>
        <label htmlFor={`roster-add-${campaignId}`}>Add a volunteer</label>
        <input
          id={`roster-add-${campaignId}`}
          type="text"
          list={`roster-suggestions-${campaignId}`}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <datalist id={`roster-suggestions-${campaignId}`}>
          {addable.map((volunteer) => (
            <option key={volunteer.volunteerId} value={volunteer.displayName} />
          ))}
        </datalist>
        <button className="button" type="submit" disabled={pending || !name.trim()}>
          Add
        </button>
      </form>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
