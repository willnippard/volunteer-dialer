// Pure helpers for the city backfill. A large share of Qomon contacts carry a
// postal code but no city -- mostly the national membership import, which
// arrived with a street and a postal code and nothing else. Rather than trust
// an external postal-code database, the city is inferred from the contacts
// that DO have one: the same account, the same spellings, no new dependency.
//
// Kept out of the runner so the inference can be tested against real exported
// pairs without reading a file or touching Qomon.

export interface AddressRow {
  qomonId: string;
  postalCode: string;
  city: string | null;
}

// Canadian postal codes are ANA NAN. Exports are inconsistent about case and
// the middle space ("N2K 3B9", "n2g3h9", "N2M3J5 "), so everything is folded
// to ANANAN before use. Anything that doesn't match is not a postal code we
// can reason about -- returning null keeps it out of both the reference map
// and the fill set instead of silently producing a bogus FSA.
export function normalizePostalCode(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const compact = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-Z]\d[A-Z]\d[A-Z]\d$/.test(compact) ? compact : null;
}

// Forward sortation area: the first three characters, the coarsest unit that
// still names a place.
export function fsaOf(postalCode: string): string {
  return postalCode.slice(0, 3);
}

// A second character of 0 means a rural FSA. These routinely span several
// villages and townships, so an FSA-level guess there is far weaker than in a
// city -- the output flags them rather than hiding the difference.
export function isRuralFsa(postalCode: string): boolean {
  return postalCode[1] === "0";
}

// Cities arrive with inconsistent capitalisation and padding across imports
// ("KITCHENER", "kitchener "). Tally on a folded key so those are one city,
// but hand back the spelling used most often so the backfill writes values
// that look like the rest of the account rather than a normalised invention.
function cityKey(city: string): string {
  return city.trim().toLowerCase().replace(/\s+/g, " ");
}

interface Tally {
  total: number;
  spellings: Map<string, { city: string; count: number }>;
}

export interface Winner {
  city: string;
  share: number;
  samples: number;
}

function addToTally(tallies: Map<string, Tally>, key: string, city: string): void {
  let tally = tallies.get(key);
  if (!tally) {
    tally = { total: 0, spellings: new Map() };
    tallies.set(key, tally);
  }
  tally.total += 1;
  const folded = cityKey(city);
  const seen = tally.spellings.get(folded);
  if (seen) seen.count += 1;
  else tally.spellings.set(folded, { city: city.trim(), count: 1 });
}

function winnerOf(tally: Tally | undefined): Winner | null {
  if (!tally) return null;
  let best: { city: string; count: number } | null = null;
  for (const entry of tally.spellings.values()) {
    if (!best || entry.count > best.count) best = entry;
  }
  if (!best) return null;
  return { city: best.city, share: best.count / tally.total, samples: tally.total };
}

export interface CityMap {
  byPostalCode: Map<string, Tally>;
  byFsa: Map<string, Tally>;
}

// Builds the reference from every row that already has both a postal code and
// a city. Rows missing either contribute nothing.
export function buildCityMap(rows: AddressRow[]): CityMap {
  const byPostalCode = new Map<string, Tally>();
  const byFsa = new Map<string, Tally>();
  for (const row of rows) {
    const postalCode = normalizePostalCode(row.postalCode);
    if (!postalCode || !row.city || !row.city.trim()) continue;
    addToTally(byPostalCode, postalCode, row.city);
    addToTally(byFsa, fsaOf(postalCode), row.city);
  }
  return { byPostalCode, byFsa };
}

export interface Thresholds {
  // A full postal code covers one side of one street, so even a couple of
  // neighbours agreeing is strong. It still has to be near-unanimous: a code
  // split across two city names usually means a boundary or a data error.
  postalCodeMinShare: number;
  // An FSA is a whole neighbourhood or town, so it needs both a clear majority
  // and enough contacts for that majority to mean anything.
  fsaMinShare: number;
  fsaMinSamples: number;
}

// Measured, not guessed. Holding out 20% of the contacts that already have a
// city and re-deriving it: an exact postal code match was right 72/72 at every
// setting, while an FSA backed by only 3 contacts got 213/215 -- both misses
// being a neighbouring municipality (Sutton West for Jacksons Point,
// Collingwood for Blue Mountains). Requiring 5 made the FSA route 169/169.
// That costs about 11 points of coverage, which is the right trade here: an
// unfilled row is listed for a human, a wrongly filled one looks correct.
export const DEFAULT_THRESHOLDS: Thresholds = {
  postalCodeMinShare: 0.8,
  fsaMinShare: 0.9,
  fsaMinSamples: 5,
};

export type Resolution =
  | {
      qomonId: string;
      postalCode: string;
      city: string;
      method: "postalcode" | "fsa";
      confidence: number;
      samples: number;
      rural: boolean;
    }
  | { qomonId: string; postalCode: string | null; reason: string };

export function isFilled(
  resolution: Resolution,
): resolution is Extract<Resolution, { city: string }> {
  return "city" in resolution;
}

// Exact postal code first, FSA only as a fallback. The method and the numbers
// behind it travel with every row so the review CSV can be sorted by how much
// the guess is worth rather than being taken on trust.
export function resolveCity(
  row: AddressRow,
  map: CityMap,
  thresholds: Thresholds = DEFAULT_THRESHOLDS,
): Resolution {
  const postalCode = normalizePostalCode(row.postalCode);
  if (!postalCode) {
    return { qomonId: row.qomonId, postalCode: null, reason: "no usable postal code" };
  }

  const exact = winnerOf(map.byPostalCode.get(postalCode));
  if (exact && exact.share >= thresholds.postalCodeMinShare) {
    return {
      qomonId: row.qomonId,
      postalCode,
      city: exact.city,
      method: "postalcode",
      confidence: exact.share,
      samples: exact.samples,
      rural: isRuralFsa(postalCode),
    };
  }

  const fsa = winnerOf(map.byFsa.get(fsaOf(postalCode)));
  if (fsa && fsa.share >= thresholds.fsaMinShare && fsa.samples >= thresholds.fsaMinSamples) {
    return {
      qomonId: row.qomonId,
      postalCode,
      city: fsa.city,
      method: "fsa",
      confidence: fsa.share,
      samples: fsa.samples,
      rural: isRuralFsa(postalCode),
    };
  }

  const reason = fsa
    ? `FSA ${fsaOf(postalCode)} is split across cities (best ${fsa.city} at ${Math.round(fsa.share * 100)}% of ${fsa.samples})`
    : `no contact with a city shares FSA ${fsaOf(postalCode)}`;
  return { qomonId: row.qomonId, postalCode, reason };
}

export interface BackfillResult {
  filled: Extract<Resolution, { city: string }>[];
  unresolved: Extract<Resolution, { reason: string }>[];
  referenceRows: number;
}

// The whole job: learn from the rows that have a city, fill the ones that
// don't. Rows that already have a city are never revisited -- this only ever
// adds a value where there wasn't one.
export function backfillCities(
  rows: AddressRow[],
  thresholds: Thresholds = DEFAULT_THRESHOLDS,
): BackfillResult {
  const map = buildCityMap(rows);
  const filled: Extract<Resolution, { city: string }>[] = [];
  const unresolved: Extract<Resolution, { reason: string }>[] = [];
  let referenceRows = 0;

  for (const row of rows) {
    if (row.city && row.city.trim()) {
      referenceRows += 1;
      continue;
    }
    const resolution = resolveCity(row, map, thresholds);
    if (isFilled(resolution)) filled.push(resolution);
    else unresolved.push(resolution);
  }

  return { filled, unresolved, referenceRows };
}
