import { AdminServiceError } from "@/lib/admin-errors";
import type { StaffActor } from "@/lib/auth/actor";
import type { VolunteerRepository } from "@/lib/volunteers/service";

// Volunteers and rosters as staff manage them. Any staff member in the
// organization can do all of this -- keeping names tidy and deciding who
// works a campaign is organizers' everyday work, not a permission.

export interface VolunteerSummary {
  volunteerId: string;
  displayName: string;
  lastSeenAt: string | null;
  campaignNames: string[];
  interactionCount: number;
  // Other spellings already merged into this volunteer.
  aliases: string[];
}

export interface VolunteerSummaryRepository {
  listSummaries(orgId: string): Promise<VolunteerSummary[]>;
}

export async function listVolunteerSummaries(
  actor: StaffActor,
  repository: VolunteerSummaryRepository,
): Promise<VolunteerSummary[]> {
  return repository.listSummaries(actor.orgId);
}

const MERGE_ERRORS: Record<string, string> = {
  MERGE_SAME_VOLUNTEER: "Pick two different volunteers.",
  MERGE_TARGET_INVALID: "The volunteer to keep could not be found.",
  MERGE_SOURCE_INVALID: "The volunteer to merge could not be found.",
};

// Folds `sourceId` into `targetId`: calls, feedback, claims and roster places
// move to the volunteer kept, and the merged spelling keeps signing in as
// them. The database checks both belong to the actor's organization.
export async function mergeVolunteers(
  input: { sourceId: string; targetId: string },
  actor: StaffActor,
  repository: VolunteerRepository,
): Promise<void> {
  if (!input.sourceId || !input.targetId) {
    throw new AdminServiceError("INVALID", "Pick the volunteer to merge and the one to keep.");
  }
  try {
    await repository.merge(actor.orgId, input.sourceId, input.targetId);
  } catch (error) {
    const message = error && typeof error === "object" && "message" in error ? String(error.message) : "";
    const known = Object.keys(MERGE_ERRORS).find((code) => message.includes(code));
    if (known) throw new AdminServiceError(known === "MERGE_SAME_VOLUNTEER" ? "INVALID" : "NOT_FOUND", MERGE_ERRORS[known]);
    throw error;
  }
}
