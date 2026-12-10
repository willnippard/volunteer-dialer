import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { importContactRows, parseCsvLine, readContactsCsv } from "../../scripts/lib/contacts-import";

const HEADER = "Qomon ID,First Name,Last Name,Mobile Phone,Donation Total,Membership Status,Preferred Language,city,riding,state,tags";
const ROW = '1,Ada,Lovelace,613-555-0148,120,member,en,Ottawa,Ottawa Centre,ON,"green party member, youth"';

function records(text: string) {
  return readContactsCsv(text).flatMap((result) => ("record" in result ? [result.record] : []));
}

function skips(text: string) {
  return readContactsCsv(text).flatMap((result) => ("skipReason" in result ? [result] : []));
}

describe("parseCsvLine", () => {
  it("splits plain fields", () => {
    expect(parseCsvLine("a,b,c")).toEqual(["a", "b", "c"]);
  });

  it("keeps a comma inside a quoted field", () => {
    expect(parseCsvLine('a,"b, still b",c')).toEqual(["a", "b, still b", "c"]);
  });

  it("unescapes a doubled quote inside a quoted field", () => {
    expect(parseCsvLine('a,"say ""hi""",c')).toEqual(["a", 'say "hi"', "c"]);
  });

  it("keeps trailing empty fields", () => {
    expect(parseCsvLine("a,,")).toEqual(["a", "", ""]);
  });
});

describe("readContactsCsv", () => {
  it("returns nothing for empty text", () => {
    expect(readContactsCsv("")).toEqual([]);
    expect(readContactsCsv("\n  \n")).toEqual([]);
  });

  it("maps Qomon's human-readable headers onto our column names", () => {
    expect(records(`${HEADER}\n${ROW}`)).toEqual([
      {
        qomon_id: 1,
        first_name: "Ada",
        last_name: "Lovelace",
        phone_e164: "+16135550148",
        total_donations: 120,
        member_status: "member",
        preferred_language: "en",
        city: "Ottawa",
        riding: "Ottawa Centre",
        province: "ON",
        tags: ["green party member", "youth"],
      },
    ]);
  });

  it("still accepts the older snake_case headers", () => {
    const text = "qomon_id,first_name,last_name,phone\n2,Grace,Hopper,6135550148";
    expect(records(text)[0]).toMatchObject({
      qomon_id: 2,
      first_name: "Grace",
      last_name: "Hopper",
      phone_e164: "+16135550148",
    });
  });

  it("defaults a blank donation total to zero and blank optionals to null", () => {
    const text = "qomon_id,first_name,last_name,phone,total_donations,city\n3,Grace,Hopper,6135550148,,";
    expect(records(text)[0]).toMatchObject({ total_donations: 0, city: null, tags: [] });
  });

  it("numbers rows from the first line of data, counting the header as row 1", () => {
    const text = "qomon_id,first_name,last_name,phone\n,Grace,Hopper,6135550148";
    expect(skips(text)[0].rowNumber).toBe(2);
  });

  it("skips a row whose column count does not match the header", () => {
    const text = 'qomon_id,first_name,last_name,phone\n4,Grace,"Hopper,6135550148';
    expect(skips(text)[0].skipReason).toMatch(/column count/i);
  });

  it("skips a row with a missing or non-numeric qomon_id", () => {
    const header = "qomon_id,first_name,last_name,phone";
    expect(skips(`${header}\n,Grace,Hopper,6135550148`)[0].skipReason).toMatch(/qomon_id/);
    expect(skips(`${header}\nabc,Grace,Hopper,6135550148`)[0].skipReason).toMatch(/qomon_id/);
  });

  it("skips a row missing either name", () => {
    const header = "qomon_id,first_name,last_name,phone";
    expect(skips(`${header}\n5,,Hopper,6135550148`)[0].skipReason).toMatch(/first_name/);
    expect(skips(`${header}\n5,Grace,,6135550148`)[0].skipReason).toMatch(/last_name/);
  });

  it("skips a row whose phone is not a valid Canadian number", () => {
    const text = "qomon_id,first_name,last_name,phone\n6,Grace,Hopper,+442079460958";
    expect(skips(text)[0].skipReason).toMatch(/Canadian/i);
  });

  it("skips a row with a non-numeric donation total", () => {
    const text = "qomon_id,first_name,last_name,phone,total_donations\n7,Grace,Hopper,6135550148,lots";
    expect(skips(text)[0].skipReason).toMatch(/total_donations/);
  });

  // A quoted tags cell contains the field separator, so a naive split would
  // shift every later column. This is the case that made the quoted-field
  // parser necessary in the first place.
  it("keeps later columns aligned when an earlier cell contains a quoted comma", () => {
    const text = `qomon_id,first_name,last_name,tags,phone\n8,Grace,Hopper,"a, b",6135550148`;
    expect(records(text)[0]).toMatchObject({ tags: ["a", "b"], phone_e164: "+16135550148" });
  });
});

describe("importContactRows", () => {
  function fakeDatabase() {
    const contacts = new Map<string, Record<string, unknown>>();
    const lists = new Set<string>();
    const admin = {
      from: (table: string) => ({
        upsert: (row: Record<string, unknown>) => ({
          select: () => {
            if (table === "contacts") {
              const id = `${row.org_id}:${row.qomon_id}`;
              contacts.set(id, row);
              return { single: async () => ({ data: { id }, error: null }) };
            }
            const key = `${row.campaign_id}/${row.contact_id}`;
            const isNew = !lists.has(key);
            lists.add(key);
            return Promise.resolve({ data: isNew ? [{ contact_id: row.contact_id }] : [], error: null });
          },
        }),
      }),
    } as unknown as SupabaseClient;
    return { admin, contacts, lists };
  }

  const rows = readContactsCsv(`${HEADER}\n${ROW}`);

  it("puts one shared contact on each of an organization's campaigns", async () => {
    const { admin, contacts, lists } = fakeDatabase();

    await importContactRows(admin, { id: "campaign-1", orgId: "org-1" }, rows);
    const second = await importContactRows(admin, { id: "campaign-2", orgId: "org-1" }, rows);

    expect([...contacts.keys()]).toEqual(["org-1:1"]);
    expect([...lists]).toEqual(["campaign-1/org-1:1", "campaign-2/org-1:1"]);
    expect(second).toEqual({ added: 1, updated: 0, skipped: 0 });
  });

  it("keeps each organization's own contact for the same Qomon ID", async () => {
    const { admin, contacts } = fakeDatabase();

    await importContactRows(admin, { id: "campaign-1", orgId: "org-1" }, rows);
    await importContactRows(admin, { id: "campaign-9", orgId: "org-2" }, rows);

    expect([...contacts.keys()]).toEqual(["org-1:1", "org-2:1"]);
  });

  it("counts someone already on the campaign as updated", async () => {
    const { admin } = fakeDatabase();

    await importContactRows(admin, { id: "campaign-1", orgId: "org-1" }, rows);

    expect(await importContactRows(admin, { id: "campaign-1", orgId: "org-1" }, rows)).toEqual({
      added: 0,
      updated: 1,
      skipped: 0,
    });
  });
});
