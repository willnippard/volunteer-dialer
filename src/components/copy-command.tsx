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
      {result === "Couldn't copy" ? <span aria-hidden="true">{result}</span> : null}
      <button type="button" aria-label="Copy command" title="Copy" onClick={copy}>
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {result === "Copied" ? (
            <path d="m5 13 5 5 9-12" />
          ) : (
            <>
              <rect x="9" y="9" width="12" height="12" rx="2" />
              <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
            </>
          )}
        </svg>
      </button>
      <span className="visually-hidden" role="status">
        {result}
      </span>
    </div>
  );
}
