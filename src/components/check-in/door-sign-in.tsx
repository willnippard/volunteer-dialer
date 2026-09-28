"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { EventLinks } from "@/lib/config";

export function DoorSignIn({ links }: { links: EventLinks }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const response = await fetch("/api/check-in/sign-in", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, password }),
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: string } | null;
        setError(body?.error ?? "Could not sign in.");
        return;
      }
      router.refresh();
    } catch {
      setError("Could not reach the server. Check the connection.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="door-gate">
      <form className="door-gate-card" onSubmit={submit}>
        <h1>Door check-in</h1>
        <p className="door-gate-note">
          Your name goes on every check-in you record, so the team can ask you about it later.
        </p>
        <label>
          Your name
          <input value={name} onChange={(e) => setName(e.target.value)} autoFocus autoComplete="name" />
        </label>
        <label>
          Event password
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="off"
          />
        </label>
        {error ? (
          <p className="door-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="button button--primary" disabled={submitting}>
          {submitting ? "Signing in…" : "Start checking people in"}
        </button>
      </form>

      <nav className="door-links door-links--gate" aria-label="Sign-up links">
        <a href={links.signupUrl} target="_blank" rel="noreferrer">
          Add someone to Qomon
        </a>
        <a href={links.youthMembershipUrl} target="_blank" rel="noreferrer">
          Youth membership
        </a>
        <a href={links.adultMembershipUrl} target="_blank" rel="noreferrer">
          Adult membership
        </a>
      </nav>
    </div>
  );
}
