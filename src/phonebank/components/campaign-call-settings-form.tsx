"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

const FAILURE = "Could not change that setting.";

type Field = "prioritizeDonors" | "deprioritizeMembers" | "callbacksEnabled";

// Each setting saves its own field as soon as it's ticked, so a failure on one
// leaves the others alone and the error sits next to what caused it.
function Setting({
  campaignId,
  field,
  enabled,
  label,
  hint,
}: {
  campaignId: string;
  field: Field;
  enabled: boolean;
  label: string;
  hint: string;
}) {
  const router = useRouter();
  // The choice just made, shown until the page catches up with it.
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(next: boolean) {
    if (pending) return;
    setChosen(next);
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: next }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || FAILURE);
      }
      router.refresh();
    } catch (caught) {
      setChosen(null);
      setError(caught instanceof Error ? caught.message : FAILURE);
    } finally {
      setPending(false);
    }
  }

  return (
    <div>
      <label>
        <input
          type="checkbox"
          aria-describedby={`${field}-hint`}
          checked={chosen ?? enabled}
          onChange={(event) => change(event.target.checked)}
        />
        <span>
          {label}
          <small id={`${field}-hint`}>{hint}</small>
        </span>
      </label>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function CampaignCallSettingsForm({
  campaignId,
  prioritizeDonors,
  deprioritizeMembers,
  callbacksEnabled,
}: {
  campaignId: string;
  prioritizeDonors: boolean;
  deprioritizeMembers: boolean;
  callbacksEnabled: boolean;
}) {
  return (
    <div className="choices">
      <Setting
        campaignId={campaignId}
        field="prioritizeDonors"
        enabled={prioritizeDonors}
        label="Call donors first"
        // Large donors are left out on purpose: they get their own campaign.
        hint="Small and medium donors go to the front of the line."
      />
      <Setting
        campaignId={campaignId}
        field="deprioritizeMembers"
        enabled={deprioritizeMembers}
        label="Call members last"
        hint={
          prioritizeDonors
            ? "Current and new members go to the back of the line. Donors still come first, even if they're members."
            : "Current and new members go to the back of the line."
        }
      />
      <Setting
        campaignId={campaignId}
        field="callbacksEnabled"
        enabled={callbacksEnabled}
        label="Ask about callbacks"
        hint="After a call, volunteers can note that someone wants to be called back, and when."
      />
    </div>
  );
}
