export interface Volunteer {
  id: string;
  orgId: string;
  displayName: string;
  nameKey: string;
  // Set when this row was merged into another; signing in with its name
  // resolves to that volunteer instead.
  mergedIntoId: string | null;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface VolunteerSuggestion {
  volunteerId: string;
  displayName: string;
  onRoster: boolean;
}
