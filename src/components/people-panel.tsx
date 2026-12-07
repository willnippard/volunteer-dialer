"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

type Role = "org_admin" | "organizer";

const PERMISSIONS = [
  { key: "phonebank_settings", label: "Phone bank settings", hint: "edit a phone bank's script, voicemail, password and call order" },
  { key: "phonebank_launch", label: "Phone bank launch", hint: "open or close a phone bank" },
  { key: "texting_access", label: "Texting access", hint: "texting campaigns and inbox, once texting arrives" },
  { key: "texting_send", label: "Texting send", hint: "send a text blast, once texting arrives" },
] as const;

type PermissionKey = (typeof PERMISSIONS)[number]["key"];
type Permissions = Record<PermissionKey, boolean>;

export interface PersonRow {
  staffId: string;
  name: string;
  role: Role;
  permissions: Permissions;
  mustChangePassword: boolean;
  isSuperAdmin: boolean;
}

async function send(url: string, method: string, body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const result = await response.json().catch(() => ({}));
    throw new Error(result.error || "That didn't work. Try again.");
  }
}

function PersonEditor({ person, isSelf }: { person: PersonRow; isSelf: boolean }) {
  const router = useRouter();
  const [role, setRole] = useState<Role>(person.role);
  const [permissions, setPermissions] = useState<Permissions>(person.permissions);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty =
    role !== person.role || PERMISSIONS.some(({ key }) => permissions[key] !== person.permissions[key]);

  async function run(action: () => Promise<void>) {
    setPending(true);
    setError(null);
    try {
      await action();
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn't work. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <li className="person-row">
      <div className="person-row__head">
        <strong>{person.name}</strong>
        {isSelf ? <span className="tag-pill">You</span> : null}
        {person.isSuperAdmin ? <span className="tag-pill">Super admin</span> : null}
        {person.mustChangePassword ? <span className="tag-pill">Hasn&rsquo;t signed in yet</span> : null}
      </div>
      <div className="person-row__controls">
        <label className="field-inline">
          Role
          <select value={role} disabled={pending} onChange={(event) => setRole(event.target.value as Role)}>
            <option value="org_admin">Org admin</option>
            <option value="organizer">Organizer</option>
          </select>
        </label>
        {role === "organizer" ? (
          <fieldset className="permission-list">
            <legend>Permissions</legend>
            {PERMISSIONS.map(({ key, label, hint }) => (
              <label key={key} className="checkbox-row" title={hint}>
                <input
                  type="checkbox"
                  checked={permissions[key]}
                  disabled={pending}
                  onChange={() => setPermissions((current) => ({ ...current, [key]: !current[key] }))}
                />
                {label}
              </label>
            ))}
          </fieldset>
        ) : (
          <p className="field-hint">Org admins can do everything, including managing people.</p>
        )}
      </div>
      <div className="person-row__actions">
        <button
          className="button"
          type="button"
          disabled={!dirty || pending}
          onClick={() =>
            run(() => send(`/api/admin/people/${person.staffId}`, "PATCH", { role, permissions }))
          }
        >
          {pending ? "Saving" : "Save"}
        </button>
        {confirmingRemove ? (
          <>
            <span>Remove {person.name} from this organization?</span>
            <button
              className="button button--danger"
              type="button"
              disabled={pending}
              onClick={() => run(() => send(`/api/admin/people/${person.staffId}`, "DELETE"))}
            >
              Yes, remove
            </button>
            <button className="link-button" type="button" onClick={() => setConfirmingRemove(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button className="link-button" type="button" onClick={() => setConfirmingRemove(true)}>
            Remove
          </button>
        )}
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </li>
  );
}

function AddPersonForm() {
  const router = useRouter();
  const [existing, setExisting] = useState(false);
  const [name, setName] = useState("");
  const [temporaryPassword, setTemporaryPassword] = useState("");
  const [role, setRole] = useState<Role>("organizer");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [added, setAdded] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    setAdded(null);
    try {
      await send("/api/admin/people", "POST", { existing, name, temporaryPassword, role });
      setAdded(
        existing
          ? `${name.trim()} can now switch into this organization.`
          : `${name.trim()} can sign in with that temporary password, and will be asked to choose their own.`,
      );
      setName("");
      setTemporaryPassword("");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That didn't work. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="segmented" role="radiogroup" aria-label="Who are you adding?">
        <label className="checkbox-row">
          <input type="radio" checked={!existing} onChange={() => setExisting(false)} /> Someone new
        </label>
        <label className="checkbox-row">
          <input type="radio" checked={existing} onChange={() => setExisting(true)} /> Someone who already signs in
        </label>
      </div>
      <div className="field-group">
        <label htmlFor="person-name">Name</label>
        <input id="person-name" type="text" value={name} onChange={(event) => setName(event.target.value)} />
        <p className="field-hint">They sign in with exactly this name, so use their full name.</p>
      </div>
      {existing ? null : (
        <div className="field-group">
          <label htmlFor="person-password">Temporary password</label>
          <input
            id="person-password"
            type="text"
            autoComplete="off"
            value={temporaryPassword}
            onChange={(event) => setTemporaryPassword(event.target.value)}
          />
          <p className="field-hint">At least 8 characters. Share it with them directly; they change it on first sign-in.</p>
        </div>
      )}
      <label className="field-inline">
        Role
        <select value={role} onChange={(event) => setRole(event.target.value as Role)}>
          <option value="organizer">Organizer</option>
          <option value="org_admin">Org admin</option>
        </select>
      </label>
      {role === "organizer" ? (
        <p className="field-hint">Organizers start with no permissions. Grant them in the list above after adding.</p>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {added ? <p role="status">{added}</p> : null}
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Adding" : "Add to organization"}
      </button>
    </form>
  );
}

export function PeoplePanel({ people, selfId }: { people: PersonRow[]; selfId: string }) {
  return (
    <>
      <ul className="person-list">
        {people.map((person) => (
          <PersonEditor key={person.staffId} person={person} isSelf={person.staffId === selfId} />
        ))}
      </ul>
      <h3>Add someone</h3>
      <AddPersonForm />
    </>
  );
}
