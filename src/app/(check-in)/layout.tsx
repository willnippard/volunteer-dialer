import type { ReactNode } from "react";

// The door screen is the one place in this app that runs dark: Maxwell's is a
// dim room, and a full-brightness white screen held up at an entrance is hard
// to read and unpleasant to hold. Scoped here so no other page is affected.
export default function CheckInLayout({ children }: { children: ReactNode }) {
  return <div className="door-shell">{children}</div>;
}
