import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function CallScript({ script }: { script: string }) {
  return (
    <details className="call-script">
      <summary>Call script</summary>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{script}</ReactMarkdown>
    </details>
  );
}
