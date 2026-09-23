"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

// Each setting is its own button posting its own field, so a failure on one
// leaves the other alone and the error sits next to the control that caused it.
function SettingToggle({
  campaignId,
  field,
  enabled,
  state,
  action,
}: {
  campaignId: string;
  field: "prioritizeDonors" | "deprioritizeMembers";
  enabled: boolean;
  state: string;
  action: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [field]: !enabled }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not change the call order.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not change the call order.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="field-group">
      <p>{state}</p>
      <button className="button" type="button" disabled={pending} onClick={toggle}>
        {pending ? "Saving" : action}
      </button>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function CampaignCallOrderForm({
  campaignId,
  prioritizeDonors,
  deprioritizeMembers,
}: {
  campaignId: string;
  prioritizeDonors: boolean;
  deprioritizeMembers: boolean;
}) {
  return (
    <>
      <SettingToggle
        campaignId={campaignId}
        field="prioritizeDonors"
        enabled={prioritizeDonors}
        state={prioritizeDonors ? "Donors are dialled first." : "Donors have no priority."}
        action={prioritizeDonors ? "Stop prioritising donors" : "Prioritise donors"}
      />
      <SettingToggle
        campaignId={campaignId}
        field="deprioritizeMembers"
        enabled={deprioritizeMembers}
        state={
          deprioritizeMembers
            ? "Expired and lapsed contacts are dialled before current members."
            : "Members and non-members are dialled in the same order."
        }
        action={deprioritizeMembers ? "Call everyone in random order" : "Prioritise non-members"}
      />
      {prioritizeDonors && deprioritizeMembers ? (
        <p>Donor priority is applied first; membership breaks ties within it.</p>
      ) : null}
    </>
  );
}
