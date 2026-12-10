"use client";

import { useState } from "react";

/** A terminal command on its own line, with a button to copy it. */
export function CopyCommand({ command }: { command: string }) {
  const [result, setResult] = useState<"Copied" | "Couldn't copy" | null>(null);

  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      setResult("Copied");
    } catch {
      setResult("Couldn't copy");
    }
    setTimeout(() => setResult(null), 2000);
  }

  return (
    <div className="copy-command">
      <code>{command}</code>
      <button type="button" aria-label="Copy command" onClick={copy}>
        {result ?? "Copy"}
      </button>
      <span className="visually-hidden" role="status">
        {result}
      </span>
    </div>
  );
}
