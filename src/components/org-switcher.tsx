"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

// Shown only to staff who can work in more than one organization. Switching
// re-issues the session for the chosen organization; the server re-checks the
// membership before it does.
export function OrgSwitcher({
  organizations,
  currentOrgId,
}: {
  organizations: Array<{ id: string; name: string }>;
  currentOrgId: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function switchTo(orgId: string) {
    if (orgId === currentOrgId || pending) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch("/api/admin/active-org", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orgId }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not switch organizations.");
      }
      router.push("/admin?tab=campaigns");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not switch organizations.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="org-switcher">
      <label htmlFor="org-switcher">Organization</label>
      <select
        id="org-switcher"
        value={currentOrgId}
        disabled={pending}
        onChange={(event) => switchTo(event.target.value)}
      >
        {organizations.map((organization) => (
          <option key={organization.id} value={organization.id}>
            {organization.name}
          </option>
        ))}
      </select>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
