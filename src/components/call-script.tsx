import { CALL_SCRIPT } from "@/lib/call-script";

export function CallScript() {
  return (
    <details className="call-script">
      <summary>Call script</summary>
      <p>{CALL_SCRIPT}</p>
    </details>
  );
}
