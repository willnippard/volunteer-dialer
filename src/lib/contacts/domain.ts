import type { CustomFieldAnswer } from "@/lib/campaigns/form-config";

export interface Contact {
  id: string;
  qomonId: number;
  firstName: string;
  lastName: string;
  phoneE164: string;
  totalDonations: number;
  memberStatus: string | null;
  preferredLanguage: string | null;
  city: string | null;
  riding: string | null;
  province: string | null;
  tags: string[];
  contacted: boolean;
  contactedAt: string | null;
  claimedBy: string | null;
  claimedAt: string | null;
}

export interface ContactInteraction {
  id: string;
  contactId: string;
  campaignId: string;
  callId: string | null;
  volunteerName: string;
  outcome: string;
  notes: string | null;
  supportLevel: string | null;
  updateNeeded: boolean;
  updateNeededNotes: string | null;
  // Internal-only: this org's data team, never synced to Qomon (see
  // src/lib/qomon/sync.ts's buildInteractionNotes, which deliberately does
  // not reference this field).
  dataTeamNotes: string | null;
  customFieldAnswers: CustomFieldAnswer[];
  createdAt: string;
}
