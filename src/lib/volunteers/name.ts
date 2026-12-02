// The one implementation of how a typed volunteer name is cleaned up and
// compared. volunteers.name_key is always computed here and stored, never
// derived in SQL, so sign-in, suggestions, merges and the backfill can't drift
// apart on what counts as "the same name".

// What we show: surrounding whitespace trimmed and runs of whitespace inside
// collapsed to one space, original casing and accents kept.
export function displayName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ");
}

// What we compare: the display form, then accents stripped and lowercased, so
// "  Zoé   Tremblay" and "zoe tremblay" are the same volunteer.
export function nameKey(raw: string): string {
  return displayName(raw)
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase();
}
