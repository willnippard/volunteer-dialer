// `city` and `province` are unvalidated free text imported from Qomon's CSV
// export (see scripts/import-contacts.ts). Province may be a two-letter code
// ("ON") or a full name ("Ontario"/"Québec"), and city casing is inconsistent
// in real exports ("Kitchener" and "KITCHENER" both appear), so every lookup
// normalizes case, accents, and whitespace before matching.
//
// Resolution is province-first, city-as-exception: PROVINCE_TIMEZONES gives the
// zone covering the large majority of each province's population, and
// CITY_TIMEZONES lists only the cities that genuinely sit in a different zone.
// A city absent from that table falls back to its province, so the table stays
// small and every entry earns its place.

// Normalized province text -> canonical two-letter code. Keeping the aliases
// here rather than in PROVINCE_TIMEZONES means city keys have exactly one
// spelling of the province to hang off.
const PROVINCE_CODES: Record<string, string> = {
  ab: "ab",
  alberta: "ab",
  bc: "bc",
  "british columbia": "bc",
  mb: "mb",
  manitoba: "mb",
  nb: "nb",
  "new brunswick": "nb",
  nl: "nl",
  "newfoundland and labrador": "nl",
  newfoundland: "nl",
  ns: "ns",
  "nova scotia": "ns",
  nt: "nt",
  "northwest territories": "nt",
  nu: "nu",
  nunavut: "nu",
  on: "on",
  ontario: "on",
  pe: "pe",
  pei: "pe",
  "prince edward island": "pe",
  qc: "qc",
  quebec: "qc",
  sk: "sk",
  saskatchewan: "sk",
  yt: "yt",
  yukon: "yt",
};

// Provinces that legitimately span more than one zone (BC, ON, QC, NU) map to
// whichever zone covers the large majority of their population. CITY_TIMEZONES
// below corrects the minority.
const PROVINCE_TIMEZONES: Record<string, string> = {
  ab: "America/Edmonton",
  bc: "America/Vancouver",
  mb: "America/Winnipeg",
  nb: "America/Moncton",
  nl: "America/St_Johns",
  ns: "America/Halifax",
  nt: "America/Yellowknife",
  nu: "America/Iqaluit",
  on: "America/Toronto",
  pe: "America/Halifax",
  qc: "America/Toronto",
  sk: "America/Regina",
  yt: "America/Whitehorse",
};

// Keyed "<province code>|<normalized city>". Canadian city names repeat across
// provinces (Windsor is in ON, NS and QC; Kingston in ON and NS), so the
// province is part of the key rather than the city standing alone.
//
// America/Winnipeg is used for Ontario's Central cities in preference to the
// equivalent America/Rainy_River, which is a backward-compatibility link in
// modern tzdb releases rather than a zone in its own right.
const CITY_TIMEZONES: Record<string, string> = {
  // Northwestern Ontario keeps Central Time. Thunder Bay does not -- it is
  // Eastern despite being further west than several of these.
  "on|kenora": "America/Winnipeg",
  "on|keewatin": "America/Winnipeg",
  "on|dryden": "America/Winnipeg",
  "on|sioux lookout": "America/Winnipeg",
  "on|red lake": "America/Winnipeg",
  "on|ear falls": "America/Winnipeg",
  "on|fort frances": "America/Winnipeg",
  "on|rainy river": "America/Winnipeg",
  "on|emo": "America/Winnipeg",
  // Atikokan sits in the same district but observes EST all year, never DST.
  "on|atikokan": "America/Atikokan",

  // The BC Peace observes Mountain Time and never shifts for DST.
  "bc|fort st. john": "America/Dawson_Creek",
  "bc|fort st john": "America/Dawson_Creek",
  "bc|dawson creek": "America/Dawson_Creek",
  "bc|chetwynd": "America/Dawson_Creek",
  "bc|tumbler ridge": "America/Dawson_Creek",
  "bc|taylor": "America/Dawson_Creek",
  "bc|hudson's hope": "America/Dawson_Creek",
  "bc|hudsons hope": "America/Dawson_Creek",
  "bc|pouce coupe": "America/Dawson_Creek",
  // The East Kootenay runs on Mountain Time with DST, like Alberta.
  "bc|cranbrook": "America/Edmonton",
  "bc|kimberley": "America/Edmonton",
  "bc|fernie": "America/Edmonton",
  "bc|sparwood": "America/Edmonton",
  "bc|elkford": "America/Edmonton",
  "bc|golden": "America/Edmonton",
  "bc|invermere": "America/Edmonton",
  "bc|radium hot springs": "America/Edmonton",
  // Creston is the exception to the exception: Mountain Time, no DST.
  "bc|creston": "America/Creston",

  // Two corners of Quebec sit east of the Eastern zone.
  "qc|iles-de-la-madeleine": "America/Halifax",
  "qc|les iles-de-la-madeleine": "America/Halifax",
  "qc|cap-aux-meules": "America/Halifax",
  "qc|blanc-sablon": "America/Blanc-Sablon",
  "qc|lourdes-de-blanc-sablon": "America/Blanc-Sablon",

  // The Kivalliq region is Central and the Kitikmeot is Mountain -- up to a
  // two-hour gap from Iqaluit.
  "nu|rankin inlet": "America/Rankin_Inlet",
  "nu|arviat": "America/Rankin_Inlet",
  "nu|baker lake": "America/Rankin_Inlet",
  "nu|whale cove": "America/Rankin_Inlet",
  "nu|chesterfield inlet": "America/Rankin_Inlet",
  "nu|naujaat": "America/Rankin_Inlet",
  "nu|cambridge bay": "America/Cambridge_Bay",
  "nu|kugluktuk": "America/Cambridge_Bay",

  // Saskatchewan does not observe DST, but these two border towns follow the
  // province next door and do.
  "sk|lloydminster": "America/Edmonton",
  "sk|creighton": "America/Winnipeg",

  // Labrador runs on Atlantic Time while the island runs on Newfoundland Time.
  // The southeastern Labrador coast (L'Anse-au-Clair, Forteau, Red Bay) is the
  // exception and stays on Newfoundland Time, so it needs no entry here.
  "nl|labrador city": "America/Goose_Bay",
  "nl|wabush": "America/Goose_Bay",
  "nl|happy valley-goose bay": "America/Goose_Bay",
  "nl|goose bay": "America/Goose_Bay",
  "nl|churchill falls": "America/Goose_Bay",
  "nl|north west river": "America/Goose_Bay",
  "nl|sheshatshiu": "America/Goose_Bay",
  "nl|nain": "America/Goose_Bay",
  "nl|hopedale": "America/Goose_Bay",
  "nl|makkovik": "America/Goose_Bay",
  "nl|postville": "America/Goose_Bay",
  "nl|rigolet": "America/Goose_Bay",
  "nl|cartwright": "America/Goose_Bay",
};

const COMBINING_DIACRITICS = /[̀-ͯ]/g;

function normalize(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(COMBINING_DIACRITICS, "")
    .replace(/\s+/g, " ");
}

export interface ContactLocation {
  city: string | null;
  province: string | null;
}

export function resolveTimezone(location: ContactLocation): string | null {
  const provinceCode = PROVINCE_CODES[normalize(location.province || "")];
  if (!provinceCode) return null;

  const city = normalize(location.city || "");
  if (city) {
    const cityZone = CITY_TIMEZONES[`${provinceCode}|${city}`];
    if (cityZone) return cityZone;
  }
  return PROVINCE_TIMEZONES[provinceCode] || null;
}
