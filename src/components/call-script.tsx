import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

export function CallScript({
  script,
  dictionary = getDictionary(DEFAULT_LOCALE),
}: {
  script: string;
  dictionary?: Dictionary;
}) {
  return (
    <details className="call-script">
      <summary>{dictionary.callScript.summary}</summary>
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{script}</ReactMarkdown>
    </details>
  );
}
