"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

const FAILURE = "Could not open or close the campaign.";

// Opening a phone bank is the moment it goes live, like pressing send on a
// blast, so it has its own permission (phone bank launch) apart from editing
// the campaign's settings.
export function CampaignActiveForm({
  campaignId,
  isActive,
  canLaunch,
}: {
  campaignId: string;
  isActive: boolean;
  canLaunch: boolean;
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
        body: JSON.stringify({ isActive: !isActive }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || FAILURE);
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : FAILURE);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="campaign-status">
      <div className="campaign-status__text">
        <p>
          <span className={`status-badge${isActive ? " status-badge--active" : ""}`}>
            {isActive ? "Active" : "Closed"}
          </span>
        </p>
        <p>
          {isActive
            ? "Volunteers with the password can sign in and call."
            : "Nobody can sign in, and anyone signed in is stopped on their next click."}
          {canLaunch ? null : " Opening or closing it needs the phone bank launch permission."}
        </p>
      </div>
      {canLaunch ? (
        <button
          className={`button ${isActive ? "button--danger" : "button--primary"}`}
          type="button"
          disabled={pending}
          onClick={toggle}
        >
          {pending ? "Saving" : isActive ? "Close campaign" : "Open campaign"}
        </button>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
