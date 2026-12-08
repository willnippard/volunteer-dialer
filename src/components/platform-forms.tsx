"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

const FAILURE = "That didn't work. Try again.";

async function send(url: string, method: string, body: unknown) {
  const response = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || FAILURE);
  return result;
}

export function CreateOrganizationForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await send("/api/platform/organizations", "POST", { name });
      setName("");
      // Straight to the new organization, to fill in its integrations.
      router.push(`/platform?org=${result.organization.id}`);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : FAILURE);
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <div className="field-group">
        <label htmlFor="new-org-name">Organization name</label>
        <input id="new-org-name" type="text" value={name} onChange={(event) => setName(event.target.value)} />
        <p className="field-hint">Its slug, used by the import scripts, is made from this name.</p>
      </div>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <button className="button button--primary" type="submit" disabled={pending || !name.trim()}>
        {pending ? "Creating" : "Create organization"}
      </button>
    </form>
  );
}

// Switches into the organization and opens its dashboard, where its people,
// campaigns and volunteers are managed.
export function WorkInOrganizationButton({ orgId, current }: { orgId: string; current: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (current) return <span className="tag-pill">Working here</span>;

  return (
    <>
      <button
        className="button"
        type="button"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          setError(null);
          try {
            await send("/api/admin/active-org", "POST", { orgId });
            router.push("/admin?tab=people");
            router.refresh();
          } catch (caught) {
            setError(caught instanceof Error ? caught.message : FAILURE);
            setPending(false);
          }
        }}
      >
        {pending ? "Switching" : "Work in this organization"}
      </button>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </>
  );
}

export interface IntegrationValues {
  qomonBaseUrl: string;
  twilioAccountSid: string;
  twilioApiKeySid: string;
  twilioTwimlAppSid: string;
  twilioPhoneNumber: string;
}

export interface SecretHints {
  qomonApiKey: string | null;
  twilioAuthToken: string | null;
  twilioApiKeySecret: string | null;
}

const PLAIN_FIELDS: Array<{ key: keyof IntegrationValues; label: string; placeholder: string }> = [
  { key: "qomonBaseUrl", label: "Qomon base URL", placeholder: "https://incoming.qomon.app" },
  { key: "twilioAccountSid", label: "Twilio subaccount SID", placeholder: "AC…" },
  { key: "twilioApiKeySid", label: "Twilio API key SID", placeholder: "SK…" },
  { key: "twilioTwimlAppSid", label: "TwiML App SID", placeholder: "AP…" },
  { key: "twilioPhoneNumber", label: "Caller ID number", placeholder: "+16135550123" },
];

const SECRET_FIELDS: Array<{ key: keyof SecretHints; label: string }> = [
  { key: "qomonApiKey", label: "Qomon API key" },
  { key: "twilioAuthToken", label: "Twilio auth token" },
  { key: "twilioApiKeySecret", label: "Twilio API key secret" },
];

// Secrets are write-only: the form shows whether each is set and how it ends,
// never the value. Leaving a secret blank keeps what's stored; clearing one
// is explicit.
export function OrganizationIntegrationsForm({
  orgId,
  values,
  hints,
  isDefault,
}: {
  orgId: string;
  values: IntegrationValues;
  hints: SecretHints;
  isDefault: boolean;
}) {
  const router = useRouter();
  const [plain, setPlain] = useState<IntegrationValues>(values);
  const [secrets, setSecrets] = useState<Record<keyof SecretHints, string>>({
    qomonApiKey: "",
    twilioAuthToken: "",
    twilioApiKeySecret: "",
  });
  const [cleared, setCleared] = useState<Set<keyof SecretHints>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const integrations: Record<string, string | null> = {};
    for (const { key } of PLAIN_FIELDS) if (plain[key] !== values[key]) integrations[key] = plain[key];
    for (const { key } of SECRET_FIELDS) {
      if (secrets[key].trim()) integrations[key] = secrets[key];
      else if (cleared.has(key)) integrations[key] = null;
    }
    setPending(true);
    setError(null);
    setSaved(false);
    try {
      await send(`/api/platform/organizations/${orgId}`, "PATCH", { integrations });
      setSecrets({ qomonApiKey: "", twilioAuthToken: "", twilioApiKeySecret: "" });
      setCleared(new Set());
      setSaved(true);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : FAILURE);
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form integrations-form" noValidate onSubmit={handleSubmit}>
      {isDefault ? (
        <p className="field-hint">
          This is the default organization: anything left blank here falls back to the deployment&rsquo;s
          QOMON_* and TWILIO_* environment variables.
        </p>
      ) : null}
      {PLAIN_FIELDS.map(({ key, label, placeholder }) => (
        <div className="field-group" key={key}>
          <label htmlFor={`${orgId}-${key}`}>{label}</label>
          <input
            id={`${orgId}-${key}`}
            type="text"
            placeholder={placeholder}
            value={plain[key]}
            onChange={(event) => setPlain((current) => ({ ...current, [key]: event.target.value }))}
          />
        </div>
      ))}
      {SECRET_FIELDS.map(({ key, label }) => (
        <div className="field-group" key={key}>
          <label htmlFor={`${orgId}-${key}`}>{label}</label>
          <input
            id={`${orgId}-${key}`}
            type="password"
            autoComplete="off"
            placeholder={cleared.has(key) ? "will be cleared" : hints[key] ? "leave blank to keep" : "not set"}
            value={secrets[key]}
            onChange={(event) => setSecrets((current) => ({ ...current, [key]: event.target.value }))}
          />
          <p className="field-hint">
            {hints[key] ?? "Not set."}{" "}
            {hints[key] && !cleared.has(key) ? (
              <button
                className="link-button"
                type="button"
                onClick={() => setCleared((current) => new Set(current).add(key))}
              >
                Clear
              </button>
            ) : null}
          </p>
        </div>
      ))}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {saved ? <p role="status">Saved.</p> : null}
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Saving" : "Save integrations"}
      </button>
    </form>
  );
}

// Which organization the page shows, or the form for a new one. Kept in the
// URL, so a refresh or a save stays on the same organization.
export function OrganizationPicker({
  organizations,
  selected,
}: {
  organizations: Array<{ id: string; name: string; isDefault: boolean }>;
  selected: string;
}) {
  const router = useRouter();
  return (
    <div className="org-switcher platform-picker">
      <label htmlFor="platform-org">Organization</label>
      <select
        id="platform-org"
        value={selected}
        onChange={(event) => router.push(`/platform?org=${event.target.value}`)}
      >
        {organizations.map((organization) => (
          <option key={organization.id} value={organization.id}>
            {organization.name}
            {organization.isDefault ? " (default)" : ""}
          </option>
        ))}
        <option value="new">New organization…</option>
      </select>
    </div>
  );
}
