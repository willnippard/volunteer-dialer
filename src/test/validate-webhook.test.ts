import twilio from "twilio";
import { describe, expect, it } from "vitest";
import { parseAndValidateTwilioForm } from "@/lib/twilio/validate-webhook";

const authToken = "test_auth_token";
const publicUrl = "https://dial.example.ca";
const webhookPath = "/api/twilio/status?session=abc%2B123";
const signedUrl = `${publicUrl}${webhookPath}`;
const parameters = {
  CallSid: "CAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  CallStatus: "completed",
  CallDuration: "42",
  NewFieldTwilioMayAdd: "kept",
};

function signedRequest(overrides: Record<string, string> = {}) {
  const body = { ...parameters, ...overrides };
  const signature = twilio.getExpectedTwilioSignature(authToken, signedUrl, body);
  return new Request(`http://localhost:3000${webhookPath}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "X-Twilio-Signature": signature,
    },
    body: new URLSearchParams(body),
  });
}

describe("parseAndValidateTwilioForm", () => {
  it("accepts the exact signed URL and every posted field", async () => {
    const result = await parseAndValidateTwilioForm(signedRequest(), authToken, publicUrl);

    expect(Object.fromEntries(result)).toEqual(parameters);
  });

  it("rejects a body changed after signing", async () => {
    const request = signedRequest();
    const changed = new Request(request.url, {
      method: "POST",
      headers: request.headers,
      body: new URLSearchParams({ ...parameters, CallDuration: "420" }),
    });

    await expect(parseAndValidateTwilioForm(changed, authToken, publicUrl)).rejects.toThrow(
      "Invalid Twilio signature",
    );
  });

  it("rejects a missing signature", async () => {
    const request = new Request(`http://localhost:3000${webhookPath}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(parameters),
    });

    await expect(parseAndValidateTwilioForm(request, authToken, publicUrl)).rejects.toThrow(
      "Invalid Twilio signature",
    );
  });
});
