// The AGPL requires that anyone using this app over a network can get its
// source. If you run a modified copy, point this at your own fork.
export const SOURCE_CODE_URL = "https://github.com/willnippard/volunteer-dialer";

export function SourceFooter({ label }: { label: string }) {
  return (
    <footer className="source-footer">
      <a href={SOURCE_CODE_URL} target="_blank" rel="noopener noreferrer">
        {label}
      </a>
    </footer>
  );
}
