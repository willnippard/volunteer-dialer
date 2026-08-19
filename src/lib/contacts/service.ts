import type { Contact, ContactInteraction, ContactOutcome } from "@/lib/contacts/domain";
import { isContactOutcome } from "@/lib/contacts/domain";

export interface SupportLevelOption {
  label: string;
  qomonOptionId: number;
}

export interface SubmitInteractionInput {
  contactId: string;
  volunteerName: string;
  outcome: string;
  notes?: string;
  supportLevel?: string;
  callId?: string;
}

export interface ContactRepository {
  claimNext(volunteerName: string): Promise<Contact | null>;
  insertInteraction(input: {
    contactId: string;
    volunteerName: string;
    outcome: ContactOutcome;
    notes: string | null;
    supportLevel: string | null;
    callId: string | null;
  }): Promise<ContactInteraction>;
  listActiveSupportLevels(): Promise<SupportLevelOption[]>;
}

export type ContactServiceErrorCode = "INVALID_OUTCOME" | "INVALID_SUPPORT_LEVEL" | "INVALID_CONTACT_ID";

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
  volunteerName: string,
  repository: ContactRepository,
): Promise<Contact | null> {
  return repository.claimNext(volunteerName);
}

export async function submitInteraction(
  input: SubmitInteractionInput,
  repository: ContactRepository,
): Promise<ContactInteraction> {
  if (!UUID_PATTERN.test(input.contactId)) {
    throw new ContactServiceError("INVALID_CONTACT_ID", "That contact could not be found.");
  }
  if (!isContactOutcome(input.outcome)) {
    throw new ContactServiceError("INVALID_OUTCOME", "Choose a call outcome before submitting.");
  }

  let supportLevel: string | null = null;
  if (input.supportLevel) {
    const activeLevels = await repository.listActiveSupportLevels();
    const match = activeLevels.find((level) => level.label === input.supportLevel);
    if (!match) {
      throw new ContactServiceError(
        "INVALID_SUPPORT_LEVEL",
        "That support level is no longer available.",
      );
    }
    supportLevel = match.label;
  }

  return repository.insertInteraction({
    contactId: input.contactId,
    volunteerName: input.volunteerName,
    outcome: input.outcome,
    notes: input.notes?.trim() || null,
    supportLevel,
    callId: input.callId || null,
  });
}

export async function listSupportLevels(repository: ContactRepository): Promise<SupportLevelOption[]> {
  return repository.listActiveSupportLevels();
}
