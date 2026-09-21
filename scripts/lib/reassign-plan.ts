export interface ContactOwnership {
  qomonId: number;
  campaignId: string;
  contacted: boolean;
}

export interface ReassignSource {
  campaignId: string;
  total: number;
  contacted: number;
}

export interface ReassignPlan {
  /** Contacts that will change campaign. */
  move: number[];
  /** Already owned by the target — nothing to do. */
  alreadyInTarget: number[];
  /** Requested, but no contact row exists to move. */
  missing: number[];
  /** How many of `move` have already been called. */
  contactedMoving: number;
  /** What is moving, grouped by the campaign it leaves, largest first. */
  sources: ReassignSource[];
}

// Decides what a reassignment would do before any of it is done, so the
// preview the operator approves and the writes that follow come from the
// same calculation rather than two passes that could disagree.
export function planReassignment(
  requestedQomonIds: number[],
  owned: ContactOwnership[],
  targetCampaignId: string,
): ReassignPlan {
  const ownership = new Map(owned.map((entry) => [entry.qomonId, entry]));

  const move: number[] = [];
  const alreadyInTarget: number[] = [];
  const missing: number[] = [];
  const sources = new Map<string, ReassignSource>();
  let contactedMoving = 0;

  for (const qomonId of new Set(requestedQomonIds)) {
    const entry = ownership.get(qomonId);
    if (!entry) {
      missing.push(qomonId);
      continue;
    }
    if (entry.campaignId === targetCampaignId) {
      alreadyInTarget.push(qomonId);
      continue;
    }

    move.push(qomonId);
    if (entry.contacted) contactedMoving += 1;

    const source = sources.get(entry.campaignId) || {
      campaignId: entry.campaignId,
      total: 0,
      contacted: 0,
    };
    source.total += 1;
    if (entry.contacted) source.contacted += 1;
    sources.set(entry.campaignId, source);
  }

  return {
    move,
    alreadyInTarget,
    missing,
    contactedMoving,
    sources: [...sources.values()].sort((a, b) => b.total - a.total),
  };
}
