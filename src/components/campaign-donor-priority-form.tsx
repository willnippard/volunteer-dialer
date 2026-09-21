"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

// One button rather than a checkbox with a separate save: the setting has two
// states and no other field to submit alongside it.
export function CampaignDonorPriorityForm({
  campaignId,
  prioritizeDonors,
}: {
  campaignId: string;
  prioritizeDonors: boolean;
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
        body: JSON.stringify({ prioritizeDonors: !prioritizeDonors }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not change donor prioritisation.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not change donor prioritisation.");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="field-group">
      <p>
        {prioritizeDonors
          ? "Donors are dialled first in this campaign."
          : "Contacts are dialled in random order."}
      </p>
      <button className="button" type="button" disabled={pending} onClick={toggle}>
        {pending
          ? "Saving"
          : prioritizeDonors
            ? "Stop prioritising donors"
            : "Prioritise donors"}
      </button>
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
