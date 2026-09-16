import type {
  CampaignVoicemail,
  VoicemailMatchField,
  VoicemailMatchOperator,
} from "@/lib/campaigns/voicemail-rules";

export interface CampaignVoicemailRepository {
  listByCampaign(campaignId: string): Promise<CampaignVoicemail[]>;
  findById(id: string): Promise<CampaignVoicemail | null>;
  create(input: Omit<CampaignVoicemail, "id">): Promise<CampaignVoicemail>;
  updateCondition(
    id: string,
    condition: {
      matchField: VoicemailMatchField | null;
      matchOperator: VoicemailMatchOperator | null;
      matchValues: string[] | null;
    },
  ): Promise<void>;
  updateLabel(id: string, label: string): Promise<void>;
  remove(id: string): Promise<void>;
  move(id: string, direction: "up" | "down"): Promise<void>;
  nextPosition(campaignId: string): Promise<number>;
  listFieldValues(campaignId: string, field: VoicemailMatchField): Promise<string[]>;
}

export type VoicemailServiceErrorCode =
  | "VOICEMAIL_NOT_FOUND"
  | "DEFAULT_REQUIRED"
  | "DEFAULT_EXISTS"
  | "INVALID_CONDITION";

export class VoicemailServiceError extends Error {
  constructor(
    public readonly code: VoicemailServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "VoicemailServiceError";
  }
}

export interface CreateVoicemailInput {
  campaignId: string;
  label: string;
  matchField: VoicemailMatchField | null;
  matchOperator: VoicemailMatchOperator | null;
  matchValues: string[] | null;
}

function assertConditionShape(input: CreateVoicemailInput) {
  const isDefault = input.matchField === null;
  if (isDefault) {
    if (input.matchOperator !== null || input.matchValues !== null) {
      throw new VoicemailServiceError(
        "INVALID_CONDITION",
        "The default recording cannot carry a condition.",
      );
    }
    return;
  }
  if (!input.matchOperator || !input.matchValues || input.matchValues.length === 0) {
    throw new VoicemailServiceError("INVALID_CONDITION", "Choose at least one value for this rule.");
  }
}

export async function createVoicemail(
  input: CreateVoicemailInput,
  repository: CampaignVoicemailRepository,
): Promise<CampaignVoicemail> {
  assertConditionShape(input);

  if (input.matchField === null) {
    const existing = await repository.listByCampaign(input.campaignId);
    if (existing.some((row) => row.matchField === null)) {
      throw new VoicemailServiceError(
        "DEFAULT_EXISTS",
        "This campaign already has a default recording.",
      );
    }
  }

  const position = await repository.nextPosition(input.campaignId);
  // objectPath is left empty here: it has to embed the row's own id, so the
  // repository generates the id and fills the path in one insert.
  return repository.create({
    campaignId: input.campaignId,
    label: input.label.trim(),
    objectPath: "",
    position,
    matchField: input.matchField,
    matchOperator: input.matchOperator,
    matchValues: input.matchValues,
  });
}

export async function deleteVoicemail(
  id: string,
  repository: CampaignVoicemailRepository,
): Promise<CampaignVoicemail> {
  const target = await repository.findById(id);
  if (!target) {
    throw new VoicemailServiceError("VOICEMAIL_NOT_FOUND", "That recording could not be found.");
  }

  if (target.matchField === null) {
    const siblings = await repository.listByCampaign(target.campaignId);
    // The default is where every unmatched contact lands. Removing it while
    // rules exist would leave those contacts with no recording at all.
    if (siblings.some((row) => row.id !== id)) {
      throw new VoicemailServiceError(
        "DEFAULT_REQUIRED",
        "Delete the conditional recordings first — the default is where unmatched contacts go.",
      );
    }
  }

  await repository.remove(id);
  return target;
}

export async function updateVoicemailCondition(
  id: string,
  condition: {
    matchField: VoicemailMatchField | null;
    matchOperator: VoicemailMatchOperator | null;
    matchValues: string[] | null;
  },
  repository: CampaignVoicemailRepository,
): Promise<void> {
  const target = await repository.findById(id);
  if (!target) {
    throw new VoicemailServiceError("VOICEMAIL_NOT_FOUND", "That recording could not be found.");
  }

  // Turning the last rule into a second default, or the only default into a
  // rule, both leave the campaign without a destination for unmatched
  // contacts. Neither is allowed.
  if (condition.matchField === null && target.matchField !== null) {
    const siblings = await repository.listByCampaign(target.campaignId);
    if (siblings.some((row) => row.id !== id && row.matchField === null)) {
      throw new VoicemailServiceError(
        "DEFAULT_EXISTS",
        "This campaign already has a default recording.",
      );
    }
  }
  if (condition.matchField !== null && target.matchField === null) {
    const siblings = await repository.listByCampaign(target.campaignId);
    if (siblings.some((row) => row.id !== id)) {
      throw new VoicemailServiceError(
        "DEFAULT_REQUIRED",
        "This is the default recording — unmatched contacts need somewhere to go.",
      );
    }
  }

  assertConditionShape({
    campaignId: target.campaignId,
    label: target.label,
    ...condition,
  });

  await repository.updateCondition(id, condition);
}
