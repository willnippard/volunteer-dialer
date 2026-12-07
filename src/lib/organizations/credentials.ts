import { decryptSecret, secretHint } from "@/lib/organizations/secrets";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

// The one place an organization's Qomon and Twilio secrets are decrypted.
// Callers get plain credentials for building a client and nothing else; the
// rest of the app only ever sees whether a secret is set.
//
// The default organization -- the one the pre-organizations data was moved
// into -- falls back to the deployment's env for any credential it doesn't
// have stored, field by field. Every other organization must have its own.

export interface QomonCredentials {
  apiKey: string;
  baseUrl: string;
}

export interface TwilioCredentials {
  accountSid: string;
  apiKeySid: string;
  apiKeySecret: string;
  authToken: string;
  twimlAppSid: string;
  phoneNumber: string;
}

export class OrganizationNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OrganizationNotConfiguredError";
  }
}

export interface CredentialRow {
  is_default: boolean;
  qomon_api_key_enc: string | null;
  qomon_base_url: string | null;
  twilio_account_sid: string | null;
  twilio_auth_token_enc: string | null;
  twilio_api_key_sid: string | null;
  twilio_api_key_secret_enc: string | null;
  twilio_twiml_app_sid: string | null;
  twilio_phone_number: string | null;
}

type Env = Record<string, string | undefined>;
type Decrypt = (stored: string) => string;

const DEFAULT_QOMON_BASE_URL = "https://incoming.qomon.app";

function envValue(env: Env, name: string): string | null {
  return env[name]?.trim() || null;
}

// Pure so the fallback rules can be tested without a database or real keys.
export function resolveQomonCredentials(
  row: CredentialRow,
  env: Env,
  decrypt: Decrypt,
): QomonCredentials | null {
  const fallback = row.is_default;
  const apiKey = row.qomon_api_key_enc
    ? decrypt(row.qomon_api_key_enc)
    : fallback
      ? envValue(env, "QOMON_API_KEY")
      : null;
  if (!apiKey) return null;
  const baseUrl =
    row.qomon_base_url?.trim() ||
    (fallback ? envValue(env, "QOMON_API_BASE_URL") : null) ||
    DEFAULT_QOMON_BASE_URL;
  return { apiKey, baseUrl };
}

export function resolveTwilioCredentials(
  row: CredentialRow,
  env: Env,
  decrypt: Decrypt,
): TwilioCredentials {
  const fallback = row.is_default;
  const pick = (stored: string | null, envName: string) =>
    stored?.trim() || (fallback ? envValue(env, envName) : null);
  const pickSecret = (stored: string | null, envName: string) =>
    stored ? decrypt(stored) : fallback ? envValue(env, envName) : null;

  const credentials = {
    accountSid: pick(row.twilio_account_sid, "TWILIO_ACCOUNT_SID"),
    apiKeySid: pick(row.twilio_api_key_sid, "TWILIO_API_KEY_SID"),
    apiKeySecret: pickSecret(row.twilio_api_key_secret_enc, "TWILIO_API_KEY_SECRET"),
    authToken: pickSecret(row.twilio_auth_token_enc, "TWILIO_AUTH_TOKEN"),
    twimlAppSid: pick(row.twilio_twiml_app_sid, "TWILIO_TWIML_APP_SID"),
    phoneNumber: pick(row.twilio_phone_number, "TWILIO_PHONE_NUMBER"),
  };
  const missing = Object.entries(credentials)
    .filter(([, value]) => !value)
    .map(([key]) => key);
  if (missing.length > 0) {
    throw new OrganizationNotConfiguredError(
      `This organization's Twilio settings are incomplete (missing ${missing.join(", ")}).`,
    );
  }
  return credentials as TwilioCredentials;
}

const CREDENTIAL_COLUMNS =
  "is_default, qomon_api_key_enc, qomon_base_url, twilio_account_sid, twilio_auth_token_enc, twilio_api_key_sid, twilio_api_key_secret_enc, twilio_twiml_app_sid, twilio_phone_number";

async function loadCredentialRow(orgId: string): Promise<CredentialRow> {
  const { data, error } = await createAdminSupabaseClient()
    .from("organizations")
    .select(CREDENTIAL_COLUMNS)
    .eq("id", orgId)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new OrganizationNotConfiguredError("That organization could not be found.");
  return data as CredentialRow;
}

// Null when the organization has no Qomon key: its interactions are kept and
// simply not synced until one is set.
export async function getQomonCredentials(orgId: string): Promise<QomonCredentials | null> {
  return resolveQomonCredentials(await loadCredentialRow(orgId), process.env, (stored) => decryptSecret(stored));
}

export async function getTwilioCredentials(orgId: string): Promise<TwilioCredentials> {
  return resolveTwilioCredentials(await loadCredentialRow(orgId), process.env, (stored) => decryptSecret(stored));
}

// Twilio webhooks name their organization in the URL; URLs configured before
// organizations existed (the default organization's TwiML App) don't, and
// mean the default organization.
export async function getDefaultOrganizationId(): Promise<string> {
  const { data, error } = await createAdminSupabaseClient()
    .from("organizations")
    .select("id")
    .eq("is_default", true)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new OrganizationNotConfiguredError("No default organization exists yet.");
  return (data as { id: string }).id;
}

export interface CredentialHints {
  qomonApiKey: string | null;
  twilioAuthToken: string | null;
  twilioApiKeySecret: string | null;
}

// For the platform page: whether each stored secret is set and enough of its
// end to tell keys apart, never the value. A secret that won't decrypt (the
// ORG_SECRETS_KEY changed or is missing) says so instead of failing the page.
export async function getCredentialHints(orgId: string): Promise<CredentialHints> {
  const row = await loadCredentialRow(orgId);
  const hint = (stored: string | null) => {
    if (!stored) return null;
    try {
      return secretHint(decryptSecret(stored));
    } catch {
      return "set, but unreadable with the current ORG_SECRETS_KEY";
    }
  };
  return {
    qomonApiKey: hint(row.qomon_api_key_enc),
    twilioAuthToken: hint(row.twilio_auth_token_enc),
    twilioApiKeySecret: hint(row.twilio_api_key_secret_enc),
  };
}
