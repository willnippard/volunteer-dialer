"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";

export interface VolunteerRow {
  volunteerId: string;
  displayName: string;
  lastSeenAt: string | null;
  campaignNames: string[];
  interactionCount: number;
  aliases: string[];
}

function lastSeen(value: string | null): string {
  if (!value) return "never";
  return new Date(value).toLocaleDateString("en-CA", { year: "numeric", month: "short", day: "numeric" });
}

function MergeControl({ source, others }: { source: VolunteerRow; others: VolunteerRow[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = others.find((other) => other.volunteerId === targetId);

  async function merge() {
    if (!target || pending) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/volunteers/merge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId: source.volunteerId, targetId: target.volunteerId }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not merge.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not merge.");
      setPending(false);
    }
  }

  if (!open) {
    return (
      <button className="link-button" type="button" onClick={() => setOpen(true)}>
        Merge into…
      </button>
    );
  }

  return (
    <div className="merge-control">
      <label className="field-inline">
        Keep
        <select value={targetId} onChange={(event) => setTargetId(event.target.value)}>
          <option value="">Choose who {source.displayName} really is</option>
          {others.map((other) => (
            <option key={other.volunteerId} value={other.volunteerId}>
              {other.displayName}
            </option>
          ))}
        </select>
      </label>
      {target ? (
        <p>
          {source.displayName}&rsquo;s {source.interactionCount} call{source.interactionCount === 1 ? "" : "s"}{" "}
          and roster places move to <strong>{target.displayName}</strong>, and signing in as &ldquo;
          {source.displayName}&rdquo; will sign in as {target.displayName}. This can&rsquo;t be undone from here.
        </p>
      ) : null}
      <div className="person-row__actions">
        <button className="button button--danger" type="button" disabled={!target || pending} onClick={merge}>
          {pending ? "Merging" : "Merge"}
        </button>
        <button
          className="link-button"
          type="button"
          onClick={() => {
            setOpen(false);
            setTargetId("");
            setError(null);
          }}
        >
          Cancel
        </button>
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function VolunteersPanel({ volunteers }: { volunteers: VolunteerRow[] }) {
  const [filter, setFilter] = useState("");
  const shown = useMemo(() => {
    const needle = filter.trim().toLocaleLowerCase();
    if (!needle) return volunteers;
    return volunteers.filter(
      (volunteer) =>
        volunteer.displayName.toLocaleLowerCase().includes(needle) ||
        volunteer.aliases.some((alias) => alias.toLocaleLowerCase().includes(needle)),
    );
  }, [filter, volunteers]);

  return (
    <>
      <p>
        Everyone who has signed in to one of this organization&rsquo;s campaigns. When one person shows up under two
        names, merge the stray spelling into the right one: their calls move over, and the old spelling keeps
        working at sign-in.
      </p>
      <div className="field-group">
        <label htmlFor="volunteer-filter">Find a volunteer</label>
        <input
          id="volunteer-filter"
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
      </div>
      <div className="table-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th scope="col">Name</th>
              <th scope="col">Calls</th>
              <th scope="col">Campaigns</th>
              <th scope="col">Last signed in</th>
              <th scope="col">
                <span className="visually-hidden">Merge</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((volunteer) => (
              <tr key={volunteer.volunteerId}>
                <td>
                  {volunteer.displayName}
                  {volunteer.aliases.length > 0 ? (
                    <span className="field-hint"> also signs in as {volunteer.aliases.join(", ")}</span>
                  ) : null}
                </td>
                <td>{volunteer.interactionCount}</td>
                <td>{volunteer.campaignNames.join(", ") || "—"}</td>
                <td>{lastSeen(volunteer.lastSeenAt)}</td>
                <td>
                  <MergeControl
                    source={volunteer}
                    others={volunteers.filter((other) => other.volunteerId !== volunteer.volunteerId)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length === 0 ? <p>No volunteers match.</p> : null}
    </>
  );
}
