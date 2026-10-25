// Pure helpers for the line-type lookup, kept out of the runner so they can be
// tested without a Telnyx key or a database.

export type LineType = "mobile" | "landline" | "voip" | "tollfree" | "unknown";

// Telnyx's published docs name the fields but not their enum values, and at
// least one third-party writeup shows carrier.type coming back as a bare
// numeric code. So this maps every spelling the NANP ecosystem is known to
// use rather than trusting one, and anything unrecognized becomes "unknown"
// instead of being guessed at -- the raw string is stored alongside, so an
// unknown can be re-mapped later without paying for the lookup again.
const SPELLINGS: Record<string, LineType> = {
  mobile: "mobile",
  wireless: "mobile",
  cell: "mobile",
  cellular: "mobile",
  landline: "landline",
  fixed: "landline",
  "fixed line": "landline",
  fixed_line: "landline",
  fixedline: "landline",
  wireline: "landline",
  voip: "voip",
  "fixed voip": "voip",
  "non-fixed voip": "voip",
  "non fixed voip": "voip",
  fixedvoip: "voip",
  nonfixedvoip: "voip",
  "toll free": "tollfree",
  "toll-free": "tollfree",
  tollfree: "tollfree",
};

export function normalizeLineType(value: unknown): LineType {
  if (typeof value !== "string") return "unknown";
  const key = value.trim().toLowerCase();
  // Second lookup collapses separators so "fixed_line", "fixed-line" and
  // "fixed  line" all reach the same entry as "fixed line".
  return SPELLINGS[key] ?? SPELLINGS[key.replace(/[\s_-]+/g, " ")] ?? "unknown";
}

export interface LookupResult {
  lineType: LineType;
  raw: string | null;
  carrier: string | null;
}

// Prefers portability.line_type over carrier.type. portability is the LRN
// answer -- where the number actually lives today -- whereas a block-level
// carrier reading still describes whoever was originally assigned the NXX. For
// a list this old that difference is the entire reason we're paying: a
// landline number ported to a cell phone reads as a landline everywhere except
// the LRN data.
export function readLookup(body: unknown): LookupResult {
  const data = (body as { data?: Record<string, unknown> } | undefined)?.data ?? {};
  const portability = (data.portability ?? {}) as Record<string, unknown>;
  const carrier = (data.carrier ?? {}) as Record<string, unknown>;

  const portabilityType = normalizeLineType(portability.line_type);
  const carrierType = normalizeLineType(carrier.type);

  const rawValue =
    portabilityType !== "unknown"
      ? portability.line_type
      : carrierType !== "unknown"
        ? carrier.type
        : (portability.line_type ?? carrier.type ?? null);

  const carrierName =
    portability.spid_carrier_name ?? portability.altspid_carrier_name ?? carrier.name ?? null;

  return {
    lineType: portabilityType !== "unknown" ? portabilityType : carrierType,
    raw: typeof rawValue === "string" && rawValue.trim() ? rawValue.trim() : null,
    carrier: typeof carrierName === "string" && carrierName.trim() ? carrierName.trim() : null,
  };
}

export const PRICE_PER_LOOKUP_USD = 0.0015;

export function estimateCostUsd(numberCount: number): string {
  return `$${(numberCount * PRICE_PER_LOOKUP_USD).toFixed(2)}`;
}

// One entry per distinct number, each carrying the contact rows that share it.
// Households routinely share a landline, and a CRM export re-lists the same
// number under each family member -- billing is per number, so collapsing here
// is a straight saving on a list this size.
export function groupByNumber(
  contacts: { id: string; phone_e164: string }[],
): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const contact of contacts) {
    const ids = groups.get(contact.phone_e164);
    if (ids) ids.push(contact.id);
    else groups.set(contact.phone_e164, [contact.id]);
  }
  return groups;
}
