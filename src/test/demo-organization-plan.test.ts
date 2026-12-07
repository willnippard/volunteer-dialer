import { describe, expect, it } from "vitest";
import {
  DEMO_CAMPAIGNS,
  DEMO_ROSTER,
  DEMO_TWILIO,
  demoCallHistory,
  demoContacts,
  demoVolunteers,
} from "../../scripts/lib/demo-organization-plan";

describe("demo organization plan", () => {
  const contacts = demoContacts();

  it("only uses phone numbers reserved for fiction, in the shape the database accepts", () => {
    for (const contact of contacts) {
      expect(contact.phone_e164).toMatch(/^\+1[2-9][0-9]{2}5550(1[0-9]{2})$/);
    }
  });

  it("keeps every person unique within their campaign", () => {
    for (const campaign of DEMO_CAMPAIGNS) {
      const ids = contacts.filter((c) => c.campaignKey === campaign.key).map((c) => c.qomon_id);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("uses placeholder Twilio values in Twilio's formats", () => {
    expect(DEMO_TWILIO.twilio_account_sid).toMatch(/^AC[0-9a-f]{32}$/);
    expect(DEMO_TWILIO.twilio_api_key_sid).toMatch(/^SK[0-9a-f]{32}$/);
    expect(DEMO_TWILIO.twilio_twiml_app_sid).toMatch(/^AP[0-9a-f]{32}$/);
    expect(DEMO_TWILIO.twilio_phone_number).toMatch(/^\+1[2-9][0-9]{2}5550(1[0-9]{2})$/);
  });

  it("has volunteers with distinct name keys, including spellings worth merging", () => {
    const volunteers = demoVolunteers();
    expect(new Set(volunteers.map((v) => v.nameKey)).size).toBe(volunteers.length);
    expect(volunteers.map((v) => v.displayName)).toEqual(expect.arrayContaining(["Priya Sharma", "Priya S"]));
  });

  it("gives the roster campaign calls only from its roster, and only once per contact", () => {
    const history = demoCallHistory(contacts).filter((call) => call.campaignKey === "roster");
    expect(history.every((call) => DEMO_ROSTER.includes(call.volunteerName))).toBe(true);
    expect(new Set(history.map((call) => call.contactIndex)).size).toBe(history.length);
  });

  it("produces the same history every run", () => {
    expect(demoCallHistory(contacts)).toEqual(demoCallHistory(demoContacts()));
  });
});
