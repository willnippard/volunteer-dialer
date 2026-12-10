"use client";

import { FormEvent, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

// The browser remembers the last name a volunteer signed in with, so the
// next sign-in starts from it instead of a fresh spelling.
export const REMEMBERED_NAME_KEY = "dialer:last-volunteer-name";

function readRememberedName(): string {
  try {
    return window.localStorage.getItem(REMEMBERED_NAME_KEY) || "";
  } catch {
    return "";
  }
}

const listeners = new Set<() => void>();

function subscribeToRememberedName(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function writeRememberedName(name: string | null) {
  try {
    if (name) window.localStorage.setItem(REMEMBERED_NAME_KEY, name);
    else window.localStorage.removeItem(REMEMBERED_NAME_KEY);
  } catch {
    // Private windows and blocked storage just don't remember.
  }
  for (const listener of listeners) listener();
}

interface Suggestion {
  volunteerId: string;
  displayName: string;
}

interface NameChoice {
  suggestions: Suggestion[];
  allowNew: boolean;
  roster: Suggestion[] | null;
}

export function PasswordForm({ dictionary = getDictionary(DEFAULT_LOCALE) }: { dictionary?: Dictionary }) {
  const router = useRouter();
  // The server renders an empty field; the browser fills in the remembered
  // name until the volunteer types something of their own.
  const rememberedName = useSyncExternalStore(subscribeToRememberedName, readRememberedName, () => "");
  const [typedName, setTypedName] = useState<string | null>(null);
  const name = typedName ?? rememberedName;
  const setName = (value: string) => setTypedName(value);
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [choice, setChoice] = useState<NameChoice | null>(null);
  const [rosterFilter, setRosterFilter] = useState("");
  const strings = dictionary.passwordForm;

  async function signIn(extra: { volunteerId?: string; createNew?: boolean } = {}) {
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password, name: name.trim(), ...extra }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || strings.errors.incorrectPassword);

      if (result.status === "choose-name") {
        setChoice({ suggestions: result.suggestions, allowNew: result.allowNew, roster: result.roster });
        setPending(false);
        return;
      }

      if (result.role === "volunteer" && typeof result.name === "string") writeRememberedName(result.name);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : strings.errors.signInFailed);
      setPending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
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
    void signIn();
  }

  function forgetName() {
    writeRememberedName(null);
    setName("");
  }

  if (choice) {
    const filter = rosterFilter.trim().toLocaleLowerCase();
    const rosterMatches = choice.roster?.filter((entry) =>
      entry.displayName.toLocaleLowerCase().includes(filter),
    );
    return (
      <div className="sign-in-form choose-name">
        <h2>{strings.chooseNameHeading}</h2>
        <p>{choice.roster ? strings.rosterIntro : strings.chooseNameIntro.replace("{name}", name.trim())}</p>

        {!choice.roster && choice.suggestions.length > 0 ? (
          <ul className="choose-name-list">
            {choice.suggestions.map((suggestion) => (
              <li key={suggestion.volunteerId}>
                <button
                  className="button"
                  type="button"
                  disabled={pending}
                  onClick={() => signIn({ volunteerId: suggestion.volunteerId })}
                >
                  {suggestion.displayName}
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {choice.roster ? (
          <div className="field-group">
            <label htmlFor="roster-search">{strings.rosterSearchLabel}</label>
            <input
              id="roster-search"
              type="search"
              value={rosterFilter}
              onChange={(event) => setRosterFilter(event.target.value)}
            />
            {rosterMatches && rosterMatches.length > 0 ? (
              <ul className="choose-name-list choose-name-list--roster">
                {rosterMatches.map((entry) => (
                  <li key={entry.volunteerId}>
                    <button
                      className="button"
                      type="button"
                      disabled={pending}
                      onClick={() => signIn({ volunteerId: entry.volunteerId })}
                    >
                      {entry.displayName}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="field-hint">{strings.rosterNoMatches}</p>
            )}
            <p className="field-hint">{strings.notListed}</p>
          </div>
        ) : null}

        {choice.allowNew ? (
          <button
            className="button button--primary"
            type="button"
            disabled={pending}
            onClick={() => signIn({ createNew: true })}
          >
            {strings.newNameButton.replace("{name}", name.trim())}
          </button>
        ) : null}

        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}

        <button
          className="back-link"
          type="button"
          onClick={() => {
            setChoice(null);
            setRosterFilter("");
            setError(null);
          }}
        >
          {strings.differentNameButton}
        </button>
      </div>
    );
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
        {rememberedName && name === rememberedName ? (
          <p className="field-hint remembered-name">
            {strings.welcomeBack.replace("{name}", rememberedName)}{" "}
            <button className="link-button" type="button" onClick={forgetName}>
              {strings.notYou}
            </button>
          </p>
        ) : null}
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
