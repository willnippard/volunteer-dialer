import { describe, expect, it } from "vitest";
import { normalizeCanadianNumber } from "@/lib/phone";

describe("normalizeCanadianNumber", () => {
  it.each(["4165550198", "(416) 555-0198", "+1 416 555 0198"]) (
    "normalizes %s to one Canadian E.164 number",
    (input) => {
      expect(normalizeCanadianNumber(input)).toEqual({
        ok: true,
        e164: "+14165550198",
        display: "(416) 555-0198",
      });
    },
  );

  it.each([
    ["+1 202 555 0123", "US NANP number"],
    ["+1 876 555 0123", "Caribbean NANP number"],
    ["911", "emergency number"],
    ["41655", "short number"],
    ["call my neighbour", "alphabetic input"],
  ])("rejects a %s (%s)", (input) => {
    expect(normalizeCanadianNumber(input)).toEqual({
      ok: false,
      reason: "Enter a valid Canadian phone number.",
    });
  });
});
