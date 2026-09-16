import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { DEFAULT_LOCALE, getDictionary, type Dictionary } from "@/lib/i18n/dictionaries";

// A volunteer is mid-call when they follow a link in the script. Navigating the
// dialer away would drop the call, so every link opens in a new tab.
const components: Components = {
  a: ({ children, ...props }) => (
    <a {...props} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
};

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
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {script}
      </ReactMarkdown>
    </details>
  );
}
