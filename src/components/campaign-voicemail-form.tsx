"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export function CampaignVoicemailForm({
  campaignId,
  hasVoicemail,
}: {
  campaignId: string;
  hasVoicemail: boolean;
}) {
  const router = useRouter();
  const [file, setFile] = useState<File | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (!file) {
      setError("Choose an MP3 file first.");
      return;
    }

    setPending(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.set("file", file);
      const response = await fetch(`/api/admin/campaigns/${campaignId}/voicemail`, {
        method: "POST",
        body: formData,
      });
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || "Could not upload the voicemail.");
      }
      setFile(null);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not upload the voicemail.");
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="sign-in-form" noValidate onSubmit={handleSubmit}>
      <p>{hasVoicemail ? "A voicemail recording is set." : "No voicemail recording is set yet."}</p>
      <div className="field-group">
        <label htmlFor="campaign-voicemail-input">{hasVoicemail ? "Replace MP3" : "Upload MP3"}</label>
        <input
          id="campaign-voicemail-input"
          name="campaign-voicemail-input"
          type="file"
          accept="audio/mpeg"
          onChange={(event) => {
            setFile(event.target.files?.[0] || null);
            setError(null);
          }}
        />
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
      </div>
      <button className="button button--primary" type="submit" disabled={pending}>
        {pending ? "Uploading" : "Upload"}
      </button>
    </form>
  );
}
