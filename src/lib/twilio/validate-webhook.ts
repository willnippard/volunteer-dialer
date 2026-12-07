import twilio from "twilio";
import { getServerConfig } from "@/lib/config";
import { getDefaultOrganizationId, getTwilioCredentials } from "@/lib/organizations/credentials";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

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

// A webhook from one organization's subaccount is signed with that
// subaccount's auth token, so the organization named in the URL decides which
// token to check against. A URL with no organization -- the default
// organization's TwiML App, configured before organizations existed -- means
// the default. A forged or mismatched org fails here exactly like a bad
// signature, since its token won't verify the request.
export async function validateOrgWebhook(request: Request): Promise<{ form: URLSearchParams; orgId: string }> {
  const requested = new URL(request.url).searchParams.get("org");
  if (requested !== null && !UUID_PATTERN.test(requested)) throw new Error("Invalid organization");
  const orgId = requested ?? (await getDefaultOrganizationId());
  const credentials = await getTwilioCredentials(orgId);
  const form = await parseAndValidateTwilioForm(request, credentials.authToken, getServerConfig().appBaseUrl);
  return { form, orgId };
}
