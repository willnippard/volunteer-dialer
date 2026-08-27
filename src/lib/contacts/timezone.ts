// `province` is unvalidated free text imported from Qomon's CSV export (see
// scripts/import-contacts.ts) -- it may be a two-letter code ("ON") or a full
// name ("Ontario"/"Québec"), so lookups normalize case, accents, and
// whitespace before matching. Provinces/territories that legitimately span
// more than one zone (BC, ON, QC, NU) map to whichever zone covers the
// large majority of their population -- an accepted approximation, not a
// precise per-city lookup.
const PROVINCE_TIMEZONES: Record<string, string> = {
  ab: "America/Edmonton",
  alberta: "America/Edmonton",
  bc: "America/Vancouver",
  "british columbia": "America/Vancouver",
  mb: "America/Winnipeg",
  manitoba: "America/Winnipeg",
  nb: "America/Moncton",
  "new brunswick": "America/Moncton",
  nl: "America/St_Johns",
  "newfoundland and labrador": "America/St_Johns",
  newfoundland: "America/St_Johns",
  ns: "America/Halifax",
  "nova scotia": "America/Halifax",
  nt: "America/Yellowknife",
  "northwest territories": "America/Yellowknife",
  nu: "America/Iqaluit",
  nunavut: "America/Iqaluit",
  on: "America/Toronto",
  ontario: "America/Toronto",
  pe: "America/Halifax",
  pei: "America/Halifax",
  "prince edward island": "America/Halifax",
  qc: "America/Toronto",
  quebec: "America/Toronto",
  sk: "America/Regina",
  saskatchewan: "America/Regina",
  yt: "America/Whitehorse",
  yukon: "America/Whitehorse",
};

const COMBINING_DIACRITICS = /[̀-ͯ]/g;

function normalize(value: string): string {
  return value.trim().toLowerCase().normalize("NFD").replace(COMBINING_DIACRITICS, "");
}

export function resolveTimezone(province: string | null): string | null {
  if (!province) return null;
  const normalized = normalize(province);
  if (!normalized) return null;
  return PROVINCE_TIMEZONES[normalized] || null;
}
