import type { Campaign } from "@/lib/campaigns/domain";
import type { Volunteer, VolunteerSuggestion } from "@/lib/volunteers/domain";
import { displayName, nameKey } from "@/lib/volunteers/name";

export interface VolunteerRepository {
  findById(id: string): Promise<Volunteer | null>;
  // Follows a merge to the volunteer it now points at.
  resolve(id: string): Promise<Volunteer | null>;
  findByNameKey(orgId: string, key: string): Promise<Volunteer | null>;
  // Returns the existing row if another request created the same name first.
  create(orgId: string, displayName: string, nameKey: string): Promise<Volunteer>;
  touch(id: string): Promise<void>;
  suggest(
    orgId: string,
    campaignId: string,
    key: string,
    rosterOnly: boolean,
    limit: number,
  ): Promise<VolunteerSuggestion[]>;
  isOnRoster(campaignId: string, volunteerId: string): Promise<boolean>;
  addToRoster(campaignId: string, volunteerId: string, addedByStaffId: string | null): Promise<void>;
  removeFromRoster(campaignId: string, volunteerId: string): Promise<void>;
  listRoster(campaignId: string): Promise<Volunteer[]>;
  listByOrg(orgId: string): Promise<Volunteer[]>;
  merge(orgId: string, sourceId: string, targetId: string): Promise<void>;
}

export type VolunteerServiceErrorCode = "INVALID_NAME" | "VOLUNTEER_NOT_FOUND" | "NOT_ON_ROSTER";

export class VolunteerServiceError extends Error {
  constructor(
    public readonly code: VolunteerServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "VolunteerServiceError";
  }
}

export const SUGGESTION_LIMIT = 5;

export type VolunteerSignInResult =
  | { status: "signed-in"; volunteer: Volunteer }
  | {
      status: "choose-name";
      suggestions: VolunteerSuggestion[];
      // Open campaigns can take a new name; roster campaigns can't.
      allowNew: boolean;
      // A roster campaign's whole roster, for the searchable list. Only ever
      // sent after the campaign password has been checked.
      roster: VolunteerSuggestion[] | null;
    };

export interface VolunteerSignInInput {
  campaign: Pick<Campaign, "id" | "orgId" | "requireRoster">;
  typedName: string;
  // The volunteer picked from the suggestions or roster on a second attempt.
  chosenVolunteerId?: string;
  // "I'm new -- use this name", open campaigns only.
  createNew?: boolean;
}

// Works out which volunteer a sign-in to `campaign` is, steering people back
// to a name they used before rather than letting "Sam L." and "Samantha Lee"
// become two volunteers. Called only after the campaign password matched.
export async function resolveVolunteerSignIn(
  input: VolunteerSignInInput,
  repository: VolunteerRepository,
): Promise<VolunteerSignInResult> {
  const { campaign } = input;
  const typedDisplay = displayName(input.typedName);
  const key = nameKey(input.typedName);
  if (!key) throw new VolunteerServiceError("INVALID_NAME", "Enter your name.");

  const signIn = async (volunteer: Volunteer): Promise<VolunteerSignInResult> => {
    await repository.touch(volunteer.id);
    // In an open campaign, signing in is what puts you on the roster.
    if (!campaign.requireRoster) await repository.addToRoster(campaign.id, volunteer.id, null);
    return { status: "signed-in", volunteer };
  };

  const chooseName = async (): Promise<VolunteerSignInResult> => {
    const suggestions = await repository.suggest(
      campaign.orgId,
      campaign.id,
      key,
      campaign.requireRoster,
      SUGGESTION_LIMIT,
    );
    const roster = campaign.requireRoster
      ? (await repository.listRoster(campaign.id)).map((volunteer) => ({
          volunteerId: volunteer.id,
          displayName: volunteer.displayName,
          onRoster: true,
        }))
      : null;
    return { status: "choose-name", suggestions, allowNew: !campaign.requireRoster, roster };
  };

  const allowedHere = async (volunteer: Volunteer) =>
    volunteer.orgId === campaign.orgId &&
    (!campaign.requireRoster || (await repository.isOnRoster(campaign.id, volunteer.id)));

  // A pick from the list: trust nothing about it, re-check org and roster.
  if (input.chosenVolunteerId) {
    const chosen = await repository.resolve(input.chosenVolunteerId);
    if (!chosen || !(await allowedHere(chosen))) {
      throw new VolunteerServiceError("VOLUNTEER_NOT_FOUND", "Pick your name from the list.");
    }
    return signIn(chosen);
  }

  const existing = await repository.findByNameKey(campaign.orgId, key);
  const known = existing ? await repository.resolve(existing.id) : null;

  if (input.createNew) {
    if (campaign.requireRoster) {
      throw new VolunteerServiceError("NOT_ON_ROSTER", "Not listed? Ask your organizer to add you.");
    }
    // Asking for a new name that turns out to exist is still that volunteer.
    return signIn(known ?? (await repository.create(campaign.orgId, typedDisplay, key)));
  }

  if (known && (await allowedHere(known))) return signIn(known);
  return chooseName();
}
