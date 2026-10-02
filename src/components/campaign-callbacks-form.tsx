"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

const FAILURE = "Could not change the callback setting.";

// Separate from CampaignCallOrderForm rather than another toggle inside it:
// call order changes who gets dialled next, this changes what the feedback
// form asks. Grouping them would put an unrelated control under "Call order".
export function CampaignCallbacksForm({
  campaignId,
  callbacksEnabled,
}: {
  campaignId: string;
  callbacksEnabled: boolean;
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
        body: JSON.stringify({ callbacksEnabled: !callbacksEnabled }),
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
    <div className="field-group">
      <p>
        {callbacksEnabled
          ? "Volunteers can record that a contact asked to be called back, and roughly when."
          : "The feedback form does not ask about callbacks."}
      </p>
      <button className="button" type="button" disabled={pending} onClick={toggle}>
        {pending ? "Saving" : callbacksEnabled ? "Stop asking about callbacks" : "Ask about callbacks"}
      </button>
      {/* Turning it off hides the fields from here on; callbacks already
          recorded stay on the contact and stay in Qomon. */}
      {callbacksEnabled ? null : (
        <p>Anything already recorded is kept, and still reaches Qomon.</p>
      )}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
