import { parsePhoneNumberFromString } from "libphonenumber-js";

export type PhoneResult =
  | { ok: true; e164: string; display: string }
  | { ok: false; reason: string };

const INVALID_REASON = "Enter a valid Canadian phone number.";

export function normalizeCanadianNumber(input: string): PhoneResult {
  const value = input.trim();
  const digits = value.replace(/\D/g, "");

  if (!value || /[a-z]/i.test(value) || digits.length < 10) {
    return { ok: false, reason: INVALID_REASON };
  }

  const phone = parsePhoneNumberFromString(value, "CA");

  if (!phone || !phone.isValid() || phone.country !== "CA") {
    return { ok: false, reason: INVALID_REASON };
  }

  return {
    ok: true,
    e164: phone.number,
    display: phone.formatNational(),
  };
}
