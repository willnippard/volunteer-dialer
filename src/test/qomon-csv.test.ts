import { describe, expect, it } from "vitest";
import { parseQomonCsv } from "../../scripts/lib/qomon-csv";

describe("parseQomonCsv", () => {
  it("maps Qomon's human-readable headers to canonical column names", () => {
    const rows = parseQomonCsv(
      "Qomon ID,First Name,Last Name,Membership status,Email,Mobile Phone,City,state\n" +
        "168235051,Avalon,Nicholls,Member,a@example.com,6135550102,Kitchener,ON",
    );

    expect(rows).toEqual([
      {
        qomon_id: "168235051",
        first_name: "Avalon",
        last_name: "Nicholls",
        member_status: "Member",
        email: "a@example.com",
        phone: "6135550102",
        city: "Kitchener",
        province: "ON",
      },
    ]);
  });

  it("keeps a quoted tags cell whole rather than shifting every later column", () => {
    const rows = parseQomonCsv(
      'Qomon ID,First Name,Last Name,tags,City\n' +
        '1,Lisa,Barlow Busch,"campaign  donor, 9/23/26",Kitchener',
    );

    expect(rows[0].tags).toBe("campaign  donor, 9/23/26");
    expect(rows[0].city).toBe("Kitchener");
  });

  it("reads an escaped quote inside a quoted cell", () => {
    const rows = parseQomonCsv('First Name,Last Name\n"Jo""Jo",Smith');

    expect(rows[0].first_name).toBe('Jo"Jo');
  });

  it("ignores blank lines, including a trailing newline", () => {
    const rows = parseQomonCsv("First Name,Last Name\nAva,Nicholls\n\n");

    expect(rows).toHaveLength(1);
  });

  it("passes through headers it does not recognize", () => {
    const rows = parseQomonCsv("Qomon ID,something_odd\n1,kept");

    expect(rows[0].something_odd).toBe("kept");
  });

  it("returns nothing for an empty file", () => {
    expect(parseQomonCsv("")).toEqual([]);
  });

  it("reports a row whose cell count does not match the header", () => {
    // An unbalanced quote can still parse to the wrong width, and a misaligned
    // row would attach one person's name to another person's Qomon id.
    const rows = parseQomonCsv("Qomon ID,First Name,Last Name\n1,Only,Two,Extra");

    expect(rows[0].__malformed).toBe("true");
  });
});
