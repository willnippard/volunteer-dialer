"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { CampaignOwner } from "@/lib/campaigns/domain";

export function CampaignOwnersForm({
  campaignId,
  owners,
  admins,
}: {
  campaignId: string;
  owners: CampaignOwner[];
  admins: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ownerIds = new Set(owners.map((owner) => owner.adminId));

  async function addOwner(adminId: string) {
    setPendingId(adminId);
    setError(null);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}/owners`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ adminId }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not add owner.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add owner.");
    } finally {
      setPendingId(null);
    }
  }

  async function removeOwner(adminId: string) {
    setPendingId(adminId);
    setError(null);
    try {
      const response = await fetch(`/api/admin/campaigns/${campaignId}/owners/${adminId}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not remove owner.");
      }
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not remove owner.");
    } finally {
      setPendingId(null);
    }
  }

  return (
    <div className="sign-in-form">
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      {admins.map((admin) => (
        <label key={admin.id} className="checkbox-row">
          <input
            type="checkbox"
            checked={ownerIds.has(admin.id)}
            disabled={pendingId === admin.id}
            onChange={() => (ownerIds.has(admin.id) ? removeOwner(admin.id) : addOwner(admin.id))}
          />
          {admin.name}
        </label>
      ))}
    </div>
  );
}
