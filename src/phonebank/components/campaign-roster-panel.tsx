"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { VolunteerCombobox } from "@/phonebank/components/volunteer-combobox";
import { nameKey } from "@/lib/volunteers/name";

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

const SIGN_IN_CHOICES = [
  {
    rosterOnly: false,
    label: "Anyone with the password",
    hint: "Signing in adds them to the list below.",
  },
  {
    rosterOnly: true,
    label: "Only people on the list below",
    hint: "They still need the password, then pick their name.",
  },
];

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
  // The choice just made, shown until the page catches up with it.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const onRoster = new Set(roster.map((entry) => entry.volunteerId));
  const addable = organizationVolunteers.filter((volunteer) => !onRoster.has(volunteer.volunteerId));

  async function run(action: () => Promise<void>) {
    setPending(true);
    setError(null);
    try {
      await action();
      router.refresh();
    } catch (caught) {
      setChosen(null);
      setError(caught instanceof Error ? caught.message : FAILURE);
    } finally {
      setPending(false);
    }
  }

  function chooseSignIn(rosterOnly: boolean) {
    if (pending) return;
    setChosen(rosterOnly);
    void run(() => send(`/api/admin/campaigns/${campaignId}`, "PATCH", { requireRoster: rosterOnly }));
  }

  function add(chosen: string) {
    if (pending || !chosen.trim()) return;
    // A name that's already a volunteer's adds that volunteer; anything else
    // adds (or finds) a volunteer by that name.
    const key = nameKey(chosen);
    const match = organizationVolunteers.find((volunteer) => nameKey(volunteer.displayName) === key);
    void run(async () => {
      await send(
        `/api/admin/campaigns/${campaignId}/roster`,
        "POST",
        match ? { volunteerId: match.volunteerId } : { name: chosen },
      );
      setName("");
    });
  }

  function handleAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    add(name);
  }

  return (
    <div className="field-group">
      <fieldset className="choices">
        <legend>Who can sign in?</legend>
        {SIGN_IN_CHOICES.map(({ rosterOnly, label, hint }) => (
          <label key={label}>
            <input
              type="radio"
              name="require-roster"
              aria-describedby={`require-roster-${rosterOnly}`}
              checked={(chosen ?? requireRoster) === rosterOnly}
              onChange={() => chooseSignIn(rosterOnly)}
            />
            <span>
              {label}
              <small id={`require-roster-${rosterOnly}`}>{hint}</small>
            </span>
          </label>
        ))}
      </fieldset>

      {roster.length > 0 ? (
        <ul className="roster-list">
          {roster.map((entry) => (
            <li key={entry.volunteerId}>
              {entry.displayName}
              <button
                className="link-button"
                type="button"
                disabled={pending}
                aria-label={`Remove ${entry.displayName} from the list`}
                onClick={() => run(() => send(`/api/admin/campaigns/${campaignId}/roster/${entry.volunteerId}`, "DELETE"))}
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="field-hint">Nobody on the list yet.</p>
      )}

      <form className="roster-add" noValidate onSubmit={handleAdd}>
        <label htmlFor={`roster-add-${campaignId}`}>Add a volunteer</label>
        <VolunteerCombobox
          id={`roster-add-${campaignId}`}
          value={name}
          suggestions={addable.map((volunteer) => volunteer.displayName)}
          taken={organizationVolunteers.map((volunteer) => volunteer.displayName)}
          onChange={setName}
          onPick={(picked) => {
            setName(picked);
            add(picked);
          }}
        />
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
