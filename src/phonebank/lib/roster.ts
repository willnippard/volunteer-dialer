import { AdminServiceError } from "@/lib/admin-errors";
import type { StaffActor } from "@/lib/auth/actor";
import type { Volunteer } from "@/lib/volunteers/domain";
import { displayName, nameKey } from "@/lib/volunteers/name";
import type { VolunteerRepository } from "@/lib/volunteers/service";
import type { Campaign } from "@/phonebank/lib/campaigns/domain";
import { getManagedCampaign, type CampaignRepository } from "@/phonebank/lib/campaigns/service";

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
