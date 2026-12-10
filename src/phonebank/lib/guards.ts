import { AuthorizationError, requireVolunteerSession, type VolunteerSession } from "@/lib/auth/session";
import type { VolunteerRef } from "@/lib/contacts/service";
import type { Volunteer } from "@/lib/volunteers/domain";
import type { VolunteerRepository } from "@/lib/volunteers/service";
import { SupabaseVolunteerRepository } from "@/lib/volunteers/supabase-repository";
import type { Campaign } from "@/phonebank/lib/campaigns/domain";
import type { CampaignRepository } from "@/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";

// A volunteer as they act on a campaign right now: the session, the volunteer
// it resolves to (following a merge), and the campaign, re-checked on every
// request so closing a campaign or taking someone off its roster stops them
// immediately.
export interface VolunteerContext {
  session: VolunteerSession;
  volunteer: Volunteer;
  campaign: Campaign;
}

export interface VolunteerGuardDeps {
  volunteers: VolunteerRepository;
  campaigns: CampaignRepository;
}

function defaultVolunteerDeps(): VolunteerGuardDeps {
  return { volunteers: new SupabaseVolunteerRepository(), campaigns: new SupabaseCampaignRepository() };
}

export async function resolveVolunteerContext(
  session: VolunteerSession,
  deps: VolunteerGuardDeps = defaultVolunteerDeps(),
): Promise<VolunteerContext> {
  const volunteer = await deps.volunteers.resolve(session.volunteerId);
  if (!volunteer || volunteer.orgId !== session.orgId) {
    throw new AuthorizationError("Sign in again to keep calling.");
  }

  const campaign = await deps.campaigns.findById(session.campaignId);
  if (!campaign || campaign.orgId !== session.orgId) {
    throw new AuthorizationError("Sign in again to keep calling.");
  }
  if (!campaign.isActive) {
    throw new AuthorizationError("This campaign is closed.");
  }
  if (campaign.requireRoster && !(await deps.volunteers.isOnRoster(campaign.id, volunteer.id))) {
    throw new AuthorizationError("You're not on this campaign's roster. Ask your organizer to add you.");
  }

  return { session, volunteer, campaign };
}

// What the contacts and calls services need to know about who's acting. The
// name is the volunteer's current display name, not whatever the cookie was
// issued with, so a merge shows up in new rows straight away.
export function volunteerRef(context: VolunteerContext): VolunteerRef {
  return {
    orgId: context.campaign.orgId,
    campaignId: context.campaign.id,
    volunteerId: context.volunteer.id,
    volunteerName: context.volunteer.displayName,
  };
}

// For starting new work -- the next contact, a new call: the campaign must be
// open and the volunteer on its roster if it keeps one.
export async function requireVolunteer(deps?: VolunteerGuardDeps): Promise<VolunteerContext> {
  return resolveVolunteerContext(await requireVolunteerSession(), deps);
}

// For finishing work already under way -- hanging up, the voicemail drop,
// skipping or logging the contact in hand. Closing a campaign mid-call
// shouldn't strand the call or lose its feedback, so this only confirms who
// the volunteer is (following a merge) and that they belong to the session's
// organization.
export async function requireVolunteerIdentity(
  volunteers: VolunteerRepository = new SupabaseVolunteerRepository(),
): Promise<{ session: VolunteerSession; ref: VolunteerRef }> {
  const session = await requireVolunteerSession();
  const volunteer = await volunteers.resolve(session.volunteerId);
  if (!volunteer || volunteer.orgId !== session.orgId) {
    throw new AuthorizationError("Sign in again to keep calling.");
  }
  return {
    session,
    ref: {
      orgId: session.orgId,
      campaignId: session.campaignId,
      volunteerId: volunteer.id,
      volunteerName: volunteer.displayName,
    },
  };
}
