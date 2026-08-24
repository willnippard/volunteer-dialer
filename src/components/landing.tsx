"use client";

import { useState } from "react";
import Link from "next/link";
import { TestCall } from "@/components/test-call";
import type { VoiceDeviceAdapter } from "@/lib/twilio/browser-device";

export function Landing({ device }: { device?: VoiceDeviceAdapter }) {
  const [testCallActive, setTestCallActive] = useState(false);
  const [stepTitle, setStepTitle] = useState<string | null>(null);

  return (
    <main className="desk-shell start-shell">
      <section className="start-card">
        <p className="eyebrow">Campaign call desk</p>
        <h1>{stepTitle ?? "Test your setup"}</h1>
        <p className="start-note">
          Make a test call to check your microphone and speakers before you start calling.
        </p>
        <TestCall device={device} onActiveChange={setTestCallActive} onTitleChange={setStepTitle} />
        {testCallActive ? null : (
          <Link className="button button--primary button--call button--hero" href="/tutorial">
            Ready to get calling?
          </Link>
        )}
      </section>
    </main>
  );
}
