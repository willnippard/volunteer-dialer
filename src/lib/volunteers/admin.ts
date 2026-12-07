import { AdminServiceError } from "@/lib/admin-errors";
import type { StaffActor } from "@/lib/auth/actor";
import type { Campaign } from "@/lib/campaigns/domain";
import { getManagedCampaign, type CampaignRepository } from "@/lib/campaigns/service";
import type { Volunteer } from "@/lib/volunteers/domain";
import { displayName, nameKey } from "@/lib/volunteers/name";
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

export interface RosterDeps {
  campaigns: CampaignRepository;
  volunteers: VolunteerRepository;
}

// Every roster action starts here, so a campaign in another organization
// reads as not found exactly as it does everywhere else.
async function managedCampaign(campaignId: string, actor: StaffActor, deps: RosterDeps): Promise<Campaign> {
  return getManagedCampaign(campaignId, actor, deps.campaigns);
}

export async function listCampaignRoster(
  campaignId: string,
  actor: StaffActor,
  deps: RosterDeps,
): Promise<Volunteer[]> {
  const campaign = await managedCampaign(campaignId, actor, deps);
  return deps.volunteers.listRoster(campaign.id);
}

// Adds an existing volunteer (picked by id) or a name. A name that already
// belongs to someone in the organization -- however it's spelled, and
// following merges -- adds that person rather than a duplicate.
export async function addToCampaignRoster(
  campaignId: string,
  input: { volunteerId?: string; name?: string },
  actor: StaffActor,
  deps: RosterDeps,
): Promise<Volunteer> {
  const campaign = await managedCampaign(campaignId, actor, deps);

  let volunteer: Volunteer | null;
  if (input.volunteerId) {
    volunteer = await deps.volunteers.resolve(input.volunteerId);
    if (!volunteer || volunteer.orgId !== campaign.orgId) {
      throw new AdminServiceError("NOT_FOUND", "That volunteer could not be found.");
    }
  } else {
    const key = nameKey(input.name ?? "");
    if (!key) throw new AdminServiceError("INVALID", "Enter a name or pick a volunteer.");
    const existing = await deps.volunteers.findByNameKey(campaign.orgId, key);
    volunteer = existing
      ? await deps.volunteers.resolve(existing.id)
      : await deps.volunteers.create(campaign.orgId, displayName(input.name ?? ""), key);
    if (!volunteer) throw new AdminServiceError("NOT_FOUND", "That volunteer could not be found.");
  }

  await deps.volunteers.addToRoster(campaign.id, volunteer.id, actor.staffId);
  return volunteer;
}

export async function removeFromCampaignRoster(
  campaignId: string,
  volunteerId: string,
  actor: StaffActor,
  deps: RosterDeps,
): Promise<void> {
  const campaign = await managedCampaign(campaignId, actor, deps);
  await deps.volunteers.removeFromRoster(campaign.id, volunteerId);
}
