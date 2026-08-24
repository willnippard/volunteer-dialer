"use client";

import { useState } from "react";
import { TestCall } from "@/components/test-call";
import type { VoiceDeviceAdapter } from "@/lib/twilio/browser-device";

export function Landing({ device }: { device?: VoiceDeviceAdapter }) {
  const [stepTitle, setStepTitle] = useState<string | null>(null);

  return (
    <main className="desk-shell start-shell">
      <section className="start-card">
        <p className="eyebrow">Campaign call desk</p>
        <h1>{stepTitle ?? "Test your setup"}</h1>
        <p className="start-note">
          Make a test call to check your microphone and speakers before you start calling.
        </p>
        <TestCall device={device} autoStart onTitleChange={setStepTitle} />
      </section>
    </main>
  );
}
