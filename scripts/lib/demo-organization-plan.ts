import { displayName, nameKey } from "../../src/lib/volunteers/name";

// The demo organization's content: entirely fictional, the same on every
// run. Phone numbers sit in the 555-01xx block NANP reserves for fiction, the
// Twilio values are placeholders in Twilio's formats, and there is no Qomon
// key, so nothing here can ring a real phone or reach a real CRM.

export const DEMO_ORG = { name: "Riverbend Community Action (Demo)", slug: "demo" } as const;

export const DEMO_TWILIO = {
  twilio_account_sid: `AC${"0".repeat(32)}`,
  twilio_api_key_sid: `SK${"0".repeat(32)}`,
  twilio_twiml_app_sid: `AP${"0".repeat(32)}`,
  twilio_phone_number: "+16135550199",
} as const;

export const DEMO_SUPPORT_LEVELS = [
  { qomon_option_id: 990001, qomon_form_id: 990000, qomon_value: "convinced", label: "Convinced" },
  { qomon_option_id: 990002, qomon_form_id: 990000, qomon_value: "undecided", label: "Undecided" },
  { qomon_option_id: 990003, qomon_form_id: 990000, qomon_value: "not_convinced", label: "Not convinced" },
] as const;

export const DEMO_ORGANIZER_NAME = "Demo Organizer";

const OPEN_SCRIPT = `**Hi, is this {first name}?** My name is {your name}, and I'm a volunteer with Riverbend Community Action.

We're calling neighbours about the new riverside park and the town hall on **May 14**. Do you have a minute?

- Ask whether they've heard about the park plan.
- Invite them to the town hall, 7 pm at the Riverbend Library.
- Ask how they're feeling about it, and note it as their support level.

*Thank them, whatever they say.*`;

const ROSTER_SCRIPT = `**Hi {first name}, it's {your name} from Riverbend Community Action.** Your membership is up for renewal this month.

- Thank them for being a member.
- Ask if they'd like to renew; it's $10 for the year.
- If they have questions we can't answer, offer a callback.`;

export interface DemoCampaign {
  key: "open" | "roster";
  name: string;
  slug: string;
  callScript: string;
  repeatContacts: boolean;
  requireRoster: boolean;
  callbacksEnabled: boolean;
}

export const DEMO_CAMPAIGNS: DemoCampaign[] = [
  {
    key: "open",
    name: "Spring Park Phone Bank",
    slug: "demo-spring-park-phone-bank",
    callScript: OPEN_SCRIPT,
    // Never runs out, so it can be demoed over and over.
    repeatContacts: true,
    requireRoster: false,
    callbacksEnabled: true,
  },
  {
    key: "roster",
    name: "Member Renewal Calls",
    slug: "demo-member-renewal-calls",
    callScript: ROSTER_SCRIPT,
    // Counts down, so "people left to call" and the finish screen show.
    repeatContacts: false,
    requireRoster: true,
    callbacksEnabled: false,
  },
];

const FIRST = ["Maya", "Liam", "Noor", "Ethan", "Sofia", "Lucas", "Ava", "Oliver", "Leila", "Mateo", "Chloé", "Kai",
  "Zara", "Owen", "Amara", "Theo", "Isla", "Arjun", "Nadia", "Felix"];
const LAST = ["Bouchard", "Nguyen", "Thompson", "Singh", "Ivanova", "Okonkwo", "MacLeod", "Rossi", "Haddad", "Tremblay",
  "Campbell", "Kim", "Fraser", "Santos", "Wright", "Dubois", "Ali", "Fischer", "Murphy", "Leblanc"];
const PLACES = [
  { city: "Riverbend", riding: "Riverbend–Northfield", province: "ON", area: "613" },
  { city: "Northfield", riding: "Riverbend–Northfield", province: "ON", area: "613" },
  { city: "Cedar Falls", riding: "Cedar Falls", province: "ON", area: "705" },
  { city: "Lakeview", riding: "Lakeview–Harbour", province: "ON", area: "416" },
];
const MEMBER = ["Current (Voting)", "Expired", null, "New", null, "Current (Voting)"];
const TAGS = [["Donor - Small"], [], ["Volunteer"], ["Donor - Medium"], [], []];

export interface DemoContact {
  campaignKey: DemoCampaign["key"];
  qomon_id: number;
  first_name: string;
  last_name: string;
  phone_e164: string;
  total_donations: number;
  member_status: string | null;
  preferred_language: string;
  city: string;
  riding: string;
  province: string;
  tags: string[];
}

export function demoContacts(): DemoContact[] {
  const contacts: DemoContact[] = [];
  const add = (campaignKey: DemoCampaign["key"], index: number) => {
    const place = PLACES[index % PLACES.length];
    contacts.push({
      campaignKey,
      qomon_id: 990000000 + contacts.length + 1,
      first_name: FIRST[index % FIRST.length],
      last_name: LAST[(index * 7) % LAST.length],
      // 555-0100 to 555-0199 is reserved for fiction in every area code.
      phone_e164: `+1${place.area}5550${String(100 + (contacts.length % 100)).padStart(3, "0")}`,
      total_donations: [0, 25, 0, 120, 50, 0, 300][index % 7],
      member_status: MEMBER[index % MEMBER.length],
      preferred_language: index % 5 === 3 ? "French" : "English",
      city: place.city,
      riding: place.riding,
      province: place.province,
      tags: TAGS[index % TAGS.length],
    });
  };
  for (let i = 0; i < 28; i++) add("open", i);
  for (let i = 0; i < 16; i++) add("roster", i + 3);
  return contacts;
}

// The duplicate spellings are on purpose: they give the Volunteers screen
// something to merge.
export const DEMO_VOLUNTEER_NAMES = [
  "Priya Sharma",
  "Priya S",
  "Marcus Chen",
  "Marcus C.",
  "Élodie Gagnon",
  "Elodie G.",
  "Jordan Whitehorse",
  "Sam Okafor",
  "Hannah Lindqvist",
  "Ravi Patel",
  "Aisha Mohamed",
  "Tom Kowalski",
] as const;

// Who is on the roster-only campaign's roster.
export const DEMO_ROSTER = ["Priya Sharma", "Marcus Chen", "Hannah Lindqvist", "Ravi Patel", "Aisha Mohamed"];

export interface DemoVolunteer {
  displayName: string;
  nameKey: string;
}

export function demoVolunteers(): DemoVolunteer[] {
  return DEMO_VOLUNTEER_NAMES.map((name) => ({ displayName: displayName(name), nameKey: nameKey(name) }));
}

// A small deterministic generator, so reruns produce the same history.
function generator(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

const OUTCOMES = ["reached", "reached", "reached", "voicemail", "voicemail", "no_answer", "no_answer", "wrong_number", "do_not_call"] as const;
const NOTES = [
  "Excited about the park, will try to make the town hall.",
  "Wants more detail on parking near the library.",
  "Already signed the petition.",
  "Busy tonight, asked us to try again on the weekend.",
  "Not interested.",
  "Asked about volunteering.",
  null,
  null,
];

export interface DemoCall {
  campaignKey: DemoCampaign["key"];
  contactIndex: number;
  volunteerName: string;
  outcome: (typeof OUTCOMES)[number];
  supportLevel: string | null;
  notes: string | null;
  durationSeconds: number;
  callbackRequested: boolean;
  // Minutes before the seed runs, so the history always looks recent.
  minutesAgo: number;
}

// About three weeks of past calls, mostly on the open phone bank.
export function demoCallHistory(contacts: DemoContact[]): DemoCall[] {
  const random = generator(42);
  const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)];
  const openIndexes = contacts.flatMap((c, i) => (c.campaignKey === "open" ? [i] : []));
  const rosterIndexes = contacts.flatMap((c, i) => (c.campaignKey === "roster" ? [i] : []));
  const calls: DemoCall[] = [];

  const add = (campaignKey: DemoCampaign["key"], contactIndex: number, volunteerName: string) => {
    const outcome = pick(OUTCOMES);
    const reached = outcome === "reached";
    calls.push({
      campaignKey,
      contactIndex,
      volunteerName,
      outcome,
      supportLevel: reached ? pick(["Convinced", "Convinced", "Undecided", "Not convinced"]) : null,
      notes: reached ? pick(NOTES) : null,
      durationSeconds: reached ? 60 + Math.floor(random() * 400) : outcome === "voicemail" ? 35 : 0,
      callbackRequested: campaignKey === "open" && reached && random() < 0.15,
      minutesAgo: 60 + Math.floor(random() * 60 * 24 * 21),
    });
  };

  for (let i = 0; i < 64; i++) add("open", pick(openIndexes), pick(DEMO_VOLUNTEER_NAMES));
  // The roster campaign consumes contacts, so each is called once, by a
  // rostered volunteer, leaving some still to call.
  rosterIndexes.slice(0, 9).forEach((index) => add("roster", index, pick(DEMO_ROSTER)));

  return calls.sort((a, b) => b.minutesAgo - a.minutesAgo);
}
