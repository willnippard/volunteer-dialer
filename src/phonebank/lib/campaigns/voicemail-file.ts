// Vercel rejects request bodies over 4.5 MB before they reach the app, so the
// limit sits below that with room for the rest of the form.
export const MAX_VOICEMAIL_BYTES = 4 * 1024 * 1024;

/** What's wrong with an MP3 being uploaded, or null. Checked in the browser and again by the API. */
export function voicemailFileError(file: { size: number }): string | null {
  if (file.size <= MAX_VOICEMAIL_BYTES) return null;
  const megabytes = (Math.ceil((file.size / 1024 / 1024) * 10) / 10).toFixed(1);
  return `That MP3 is ${megabytes} MB. The limit is 4 MB, so export it at a lower quality and try again.`;
}
