import type { Contact, ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";
import type { VoicemailMatchContext } from "@/lib/campaigns/voicemail-rules";
import { isCallbackDay, isCallbackTime, isContactOutcome } from "@/lib/contacts/domain";

export interface SupportLevelOption {
  label: string;
  qomonOptionId: number;
}

// The volunteer doing the work, as resolved by requireVolunteer: their
// organization and campaign, the volunteers row (after any merge), and the
// name snapshot written alongside what they do.
export interface VolunteerRef {
  orgId: string;
  campaignId: string;
  volunteerId: string;
  volunteerName: string;
}

export interface SubmitInteractionInput {
  contactId: string;
  volunteer: VolunteerRef;
  outcome: string;
  notes?: string;
  supportLevel?: string;
  callId?: string;
  updateNeeded?: boolean;
  updateNeededNotes?: string;
  callbackRequested?: boolean;
  callbackDays?: string[];
  callbackTimes?: string[];
  dataTeamNotes?: string;
}

export interface ContactRepository {
  claimNext(volunteer: VolunteerRef): Promise<Contact | null>;
  insertInteraction(input: {
    contactId: string;
    volunteerId: string;
    volunteerName: string;
    outcome: ContactOutcome;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
    updateNeeded: boolean;
    updateNeededNotes: string | null;
    callbackRequested: boolean;
    callbackDays: string[];
    callbackTimes: string[];
    dataTeamNotes: string | null;
  }): Promise<ContactInteraction>;
  listActiveSupportLevels(orgId: string): Promise<SupportLevelOption[]>;
  releaseContact(contactId: string, volunteer: VolunteerRef): Promise<void>;
  countByCampaign(campaignId: string): Promise<{ total: number; called: number; claimed: number }>;
  getCampaignId(contactId: string): Promise<string | null>;
  getVoicemailMatchContext(
    contactId: string,
  ): Promise<(VoicemailMatchContext & { campaignId: string }) | null>;
  campaignCallbacksEnabled(campaignId: string): Promise<boolean>;
}

export type ContactServiceErrorCode =
  | "INVALID_OUTCOME"
  | "INVALID_SUPPORT_LEVEL"
  | "INVALID_CONTACT_ID"
  | "INVALID_CALLBACK_WINDOW";

export class ContactServiceError extends Error {
  constructor(
    public readonly code: ContactServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ContactServiceError";
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function claimNextContact(
  volunteer: VolunteerRef,
  repository: ContactRepository,
): Promise<Contact | null> {
  return repository.claimNext(volunteer);
}

// What Next Contact can still hand out. `claimed` counts contacts marked
// contacted, which claim_next_contact sets the moment it hands one out (and a
// skip clears), so total minus claimed is exactly the queue a volunteer sees.
export async function countRemainingContacts(
  campaignId: string,
  repository: ContactRepository,
): Promise<{ total: number; remaining: number }> {
  const { total, claimed } = await repository.countByCampaign(campaignId);
  return { total, remaining: Math.max(0, total - claimed) };
}

export async function submitInteraction(
  input: SubmitInteractionInput,
  repository: ContactRepository,
): Promise<ContactInteraction> {
  if (!UUID_PATTERN.test(input.contactId)) {
    throw new ContactServiceError("INVALID_CONTACT_ID", "That contact could not be found.");
  }

  // A volunteer signed into one campaign must not be able to write an
  // interaction (and trigger the resulting one-way Qomon sync) against a
  // contact belonging to another campaign, even by guessing a valid id. The
  // "could not be found" message is deliberately identical to the malformed-id
  // case above so a cross-campaign probe can't distinguish "wrong campaign"
  // from "doesn't exist".
  const { volunteer } = input;
  const contactCampaignId = await repository.getCampaignId(input.contactId);
  if (contactCampaignId === null || contactCampaignId !== volunteer.campaignId) {
    throw new ContactServiceError("INVALID_CONTACT_ID", "That contact could not be found.");
  }

  if (!isContactOutcome(input.outcome)) {
    throw new ContactServiceError("INVALID_OUTCOME", "Choose a call outcome before submitting.");
  }

  let supportLevel: string | null = null;
  if (input.supportLevel) {
    const activeLevels = await repository.listActiveSupportLevels(volunteer.orgId);
    const match = activeLevels.find((level) => level.label === input.supportLevel);
    if (!match) {
      throw new ContactServiceError(
        "INVALID_SUPPORT_LEVEL",
        "That support level is no longer available.",
      );
    }
    supportLevel = match.label;
  }

  const updateNeeded = Boolean(input.updateNeeded);

  // The form only renders the callback fields when the campaign collects them,
  // but that is a client-side decision. Re-check it here so a stale tab or a
  // hand-rolled request cannot write a callback into a campaign whose admins
  // have turned the section off -- the data would then be invisible in the UI
  // but still synced to Qomon as a "callback requested" tag.
  const callbackRequested =
    Boolean(input.callbackRequested) && (await repository.campaignCallbacksEnabled(volunteer.campaignId));

  let callbackDays: string[] = [];
  let callbackTimes: string[] = [];
  if (callbackRequested) {
    callbackDays = input.callbackDays || [];
    for (const day of callbackDays) {
      if (!isCallbackDay(day)) {
        throw new ContactServiceError("INVALID_CALLBACK_WINDOW", "That callback day isn't recognized.");
      }
    }
    callbackTimes = input.callbackTimes || [];
    for (const time of callbackTimes) {
      if (!isCallbackTime(time)) {
        throw new ContactServiceError(
          "INVALID_CALLBACK_WINDOW",
          "That callback time of day isn't recognized.",
        );
      }
    }
  }

  return repository.insertInteraction({
    contactId: input.contactId,
    volunteerId: volunteer.volunteerId,
    volunteerName: volunteer.volunteerName,
    outcome: input.outcome,
    notes: input.notes?.trim() || null,
    supportLevel,
    callId: input.callId || null,
    updateNeeded,
    // Only keep the detail if the flag is actually set, so a stray value
    // left over from an unchecked box never gets persisted or synced.
    updateNeededNotes: updateNeeded ? input.updateNeededNotes?.trim() || null : null,
    callbackRequested,
    // Empty here (with callbackRequested true) means "any day/time works",
    // not "not yet answered" -- discarded entirely when the flag is unset,
    // same as updateNeededNotes above.
    callbackDays,
    callbackTimes,
    dataTeamNotes: input.dataTeamNotes?.trim() || null,
  });
}

// Each organization's Qomon account has its own support levels.
export async function listSupportLevels(
  orgId: string,
  repository: ContactRepository,
): Promise<SupportLevelOption[]> {
  return repository.listActiveSupportLevels(orgId);
}

export async function getContactStats(
  campaignId: string,
  repository: ContactRepository,
): Promise<{ total: number; called: number; claimed: number }> {
  return repository.countByCampaign(campaignId);
}

export async function skipContact(
  contactId: string,
  volunteer: VolunteerRef,
  repository: ContactRepository,
): Promise<void> {
  if (!UUID_PATTERN.test(contactId)) {
    throw new ContactServiceError("INVALID_CONTACT_ID", "That contact could not be found.");
  }
  await repository.releaseContact(contactId, volunteer);
}
