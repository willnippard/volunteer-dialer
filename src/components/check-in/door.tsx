"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isSearchable } from "@/lib/check-in/domain";
import type { DoorCandidate } from "@/lib/check-in/service";
import type { EventLinks } from "@/lib/config";

// Long enough that a name typed at speed is one request, short enough that the
// list feels immediate.
const SEARCH_DEBOUNCE_MS = 250;
const RETRY_INTERVAL_MS = 15_000;

function fullName(person: DoorCandidate) {
  return `${person.firstName} ${person.lastName}`;
}

function shortTime(iso: string) {
  return new Date(iso).toLocaleTimeString("en-CA", {
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
}

function peopleLabel(count: number) {
  return count === 1 ? "1 person" : `${count} people`;
}

export function Door({ staffName, links }: { staffName: string; links: EventLinks }) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<DoorCandidate[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Ids whose check-in never reached the server. Held here rather than dropped,
  // so a wifi dip at the door costs a retry and not a person.
  const [unsent, setUnsent] = useState<string[]>([]);
  const [showWalkIn, setShowWalkIn] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const latestQuery = useRef("");

  const runSearch = useCallback(async (term: string) => {
    const response = await fetch(`/api/check-in/search?q=${encodeURIComponent(term)}`, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error("Search failed");
    const body = (await response.json()) as { results: DoorCandidate[] };
    // A slower earlier request must not overwrite a newer term's results.
    if (latestQuery.current !== term) return;
    setResults(body.results);
  }, []);

  const term = query.trim();
  // The same rule the server applies, imported rather than restated so the two
  // can't drift: one character is not a search.
  const canSearch = isSearchable(term);
  // Derived, not stored: an unsearchable box shows nothing without an effect
  // having to clear state (which would cascade renders).
  const visible = canSearch ? results : [];

  useEffect(() => {
    latestQuery.current = term;
    if (!canSearch) return;

    const timer = setTimeout(() => {
      setSearching(true);
      runSearch(term)
        .catch(() => setError("Could not search. Check the connection and try again."))
        .finally(() => setSearching(false));
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [term, canSearch, runSearch]);

  const send = useCallback(
    async (contactIds: string[]) => {
      const response = await fetch("/api/check-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contactIds }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(body?.error ?? "Could not check them in.");
      }
      // Best effort: the Qomon push must never gate the confirmation the door
      // is waiting on, so its failure is deliberately swallowed here.
      void fetch("/api/check-in/push", { method: "POST" }).catch(() => {});
      return (await response.json()) as { checkedIn: string[]; alreadyCheckedIn: string[] };
    },
    [],
  );

  async function checkInSelected() {
    const batch = selected;
    if (batch.length === 0) return;
    setError(null);
    setSelected([]);
    setSubmitting(true);

    try {
      await send(batch);
      setResults((current) =>
        current.map((person) =>
          batch.includes(person.id)
            ? {
                ...person,
                checkedInAt: person.checkedInAt ?? new Date().toISOString(),
                checkedInBy: person.checkedInBy ?? staffName,
              }
            : person,
        ),
      );
    } catch {
      setUnsent((current) => [...new Set([...current, ...batch])]);
    } finally {
      setSubmitting(false);
    }
  }

  const retryUnsent = useCallback(async () => {
    if (unsent.length === 0) return;
    const batch = unsent;
    try {
      await send(batch);
      setUnsent((current) => current.filter((id) => !batch.includes(id)));
    } catch {
      // Still down. The next tick tries again.
    }
  }, [send, unsent]);

  useEffect(() => {
    if (unsent.length === 0) return;
    const timer = setInterval(retryUnsent, RETRY_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [retryUnsent, unsent.length]);

  function toggle(person: DoorCandidate) {
    if (person.checkedInAt) return;
    setSelected((current) =>
      current.includes(person.id)
        ? current.filter((id) => id !== person.id)
        : [...current, person.id],
    );
  }

  return (
    <div className={`door${showWalkIn ? " door--adding" : ""}`}>
      <header className="door-head">
        <div className="door-head-row">
          <p className="door-who">
            Signed in as <strong>{staffName}</strong>
          </p>
          {unsent.length > 0 ? (
            <p className="door-unsent" role="status">
              {peopleLabel(unsent.length)} waiting to send
              <button type="button" className="door-retry" onClick={retryUnsent}>
                Retry now
              </button>
            </p>
          ) : null}
        </div>

        <label className="door-search">
          <span className="door-search-label">Search a name</span>
          <input
            type="search"
            role="searchbox"
            autoFocus
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            enterKeyHint="search"
            placeholder="Last name works best"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          {searching ? <span className="door-spinner" aria-hidden="true" /> : null}
          <span className="door-sr" role="status">
            {searching ? "Searching" : ""}
          </span>
        </label>

        <nav className="door-links" aria-label="Sign-up links">
          <a href={links.signupUrl} target="_blank" rel="noreferrer">
            Event page
          </a>
          <a href={links.youthMembershipUrl} target="_blank" rel="noreferrer">
            Youth membership
          </a>
          <a href={links.adultMembershipUrl} target="_blank" rel="noreferrer">
            Adult membership
          </a>
        </nav>
      </header>

      {error ? (
        <p className="door-error" role="alert">
          {error}
        </p>
      ) : null}

      <ul className="door-results">
        {visible.map((person) => {
          const isSelected = selected.includes(person.id);
          const isIn = Boolean(person.checkedInAt);
          return (
            <li key={person.id}>
              <button
                type="button"
                className={`door-row${isSelected ? " door-row--selected" : ""}${
                  isIn ? " door-row--in" : ""
                }`}
                aria-pressed={isIn ? undefined : isSelected}
                disabled={isIn}
                onClick={() => toggle(person)}
              >
                {/* Tick first in DOM order so it reads as a checkbox and can
                    never wrap below the name. */}
                <span
                  className={`door-row-tick${isIn ? " door-row-tick--done" : ""}`}
                  aria-hidden="true"
                >
                  {isSelected || isIn ? (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
                      <path
                        d="M5 12.5l4.2 4.2L19 6.5"
                        strokeWidth="2.6"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  ) : null}
                </span>
                <span className="door-row-main">
                  <span className="door-row-name">{fullName(person)}</span>
                  <span className="door-row-meta">
                    {person.city ? <span>{person.city}</span> : null}
                    {person.isMember ? (
                      <span className="door-row-member">Member</span>
                    ) : null}
                  </span>
                </span>
                {isIn ? (
                  <span className="door-row-state">
                    <span className="door-row-by">{person.checkedInBy}</span>
                    <span className="door-row-time">{shortTime(person.checkedInAt!)}</span>
                  </span>
                ) : null}
              </button>
            </li>
          );
        })}
      </ul>

      {canSearch && !searching && visible.length === 0 ? (
        <div className="door-empty">
          <p>Nobody by that name. Add them so they can be checked in.</p>
          <button type="button" className="button button--outline" onClick={() => setShowWalkIn(true)}>
            Add someone new
          </button>
        </div>
      ) : null}

      {showWalkIn ? (
        <WalkInForm
          onClose={() => setShowWalkIn(false)}
          onAdded={(person) => {
            setResults((current) => [person, ...current]);
            setShowWalkIn(false);
          }}
        />
      ) : null}

      <div className="door-action">
        <button
          type="button"
          className="button button--primary door-submit"
          disabled={selected.length === 0 || submitting}
          onClick={checkInSelected}
        >
          {submitting ? (
            <>
              <span className="door-spinner door-spinner--on-button" aria-hidden="true" />
              Checking in…
            </>
          ) : selected.length === 0 ? (
            "Check in"
          ) : (
            `Check in ${peopleLabel(selected.length)}`
          )}
        </button>
      </div>
    </div>
  );
}

function WalkInForm({
  onClose,
  onAdded,
}: {
  onClose: () => void;
  onAdded: (person: DoorCandidate) => void;
}) {
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    // Opened from a button that may be well down the page; without this the
    // form can appear below the fold and look like nothing happened.
    formRef.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
  }, []);

  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [mobile, setMobile] = useState("");
  const [email, setEmail] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/check-in/walk-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ firstName, lastName, mobile, email, notes }),
      });
      const body = (await response.json().catch(() => null)) as
        | { contact?: DoorCandidate; error?: string }
        | null;
      if (!response.ok || !body?.contact) {
        setError(body?.error ?? "Could not add them.");
        return;
      }
      onAdded(body.contact);
    } catch {
      setError("Could not reach the server. They stay unsaved for now.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="door-walkin" ref={formRef} onSubmit={submit}>
      <h2>Add someone new</h2>
      <label>
        First name
        <input value={firstName} onChange={(e) => setFirstName(e.target.value)} autoFocus />
      </label>
      <label>
        Last name
        <input value={lastName} onChange={(e) => setLastName(e.target.value)} />
      </label>
      <label>
        Mobile
        <input value={mobile} onChange={(e) => setMobile(e.target.value)} inputMode="tel" />
      </label>
      <label>
        Email
        <input value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" />
      </label>
      <label>
        Notes
        <textarea
          className="door-walkin-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          placeholder="Anything worth remembering — who they came with, what they asked for"
        />
      </label>
      {error ? (
        <p className="door-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="door-walkin-actions">
        <button type="button" className="button button--quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="button button--primary" disabled={saving}>
          {saving ? (
            <>
              <span className="door-spinner door-spinner--on-button" aria-hidden="true" />
              Adding…
            </>
          ) : (
            "Add and check in"
          )}
        </button>
      </div>
    </form>
  );
}
