"use client";

import { useState } from "react";
import { TestCall } from "@/phonebank/components/test-call";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";
import type { VoiceDeviceAdapter } from "@/lib/twilio/browser-device";

export function Landing({
  device,
  dictionary = getDictionary(DEFAULT_LOCALE),
}: {
  device?: VoiceDeviceAdapter;
  dictionary?: Dictionary;
}) {
  const [stepTitle, setStepTitle] = useState<string | null>(null);

  return (
    <main className="desk-shell start-shell">
      <section className="start-card">
        <p className="eyebrow">{dictionary.common.eyebrow}</p>
        <h1>{stepTitle ?? dictionary.landing.title}</h1>
        <p className="start-note">{dictionary.landing.note}</p>
        <TestCall device={device} autoStart onTitleChange={setStepTitle} dictionary={dictionary} />
      </section>
    </main>
  );
}
