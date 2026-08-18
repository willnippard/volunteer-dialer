import twilio from "twilio";

export async function parseAndValidateTwilioForm(
  request: Request,
  authToken: string,
  appBaseUrl: string,
): Promise<URLSearchParams> {
  const requestUrl = new URL(request.url);
  const validationUrl = `${appBaseUrl.replace(/\/$/, "")}${requestUrl.pathname}${requestUrl.search}`;
  const signature = request.headers.get("x-twilio-signature") || "";
  const formData = await request.formData();
  const values: Record<string, string> = {};

  for (const [key, value] of formData.entries()) {
    if (typeof value === "string") values[key] = value;
  }

  if (!signature || !twilio.validateRequest(authToken, signature, validationUrl, values)) {
    throw new Error("Invalid Twilio signature");
  }

  return new URLSearchParams(values);
}
