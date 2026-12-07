export interface Campaign {
  id: string;
  orgId: string;
  name: string;
  slug: string;
  callScript: string;
  isActive: boolean;
  prioritizeDonors: boolean;
  deprioritizeMembers: boolean;
  repeatContacts: boolean;
  syncToQomon: boolean;
  callbacksEnabled: boolean;
  // Only volunteers an organizer put on the roster can sign in; open
  // campaigns add whoever signs in.
  requireRoster: boolean;
  // Calls ring and connect on screen only, never through Twilio. Demo and
  // training campaigns; fixed at creation, like repeatContacts.
  simulateCalls: boolean;
  createdAt: string;
  updatedAt: string;
}

export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
