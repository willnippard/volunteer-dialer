export interface PublicConfig {
  supabaseUrl: string;
  supabasePublishableKey: string;
}

export interface AuthConfig {
  authSessionSecret: string;
}

export interface ServerConfig extends PublicConfig {
  appBaseUrl: string;
  supabaseServiceRoleKey: string;
  twilioAccountSid: string;
  twilioApiKeySid: string;
  twilioApiKeySecret: string;
  twilioAuthToken: string;
  twilioTwimlAppSid: string;
  twilioPhoneNumber: string;
  voicemailBucket: string;
  maxConcurrentCalls: number;
}

const DEFAULT_MAX_CONCURRENT_CALLS = 30;

function getMaxConcurrentCalls(): number {
  const raw = process.env.MAX_CONCURRENT_CALLS?.trim();
  if (!raw) return DEFAULT_MAX_CONCURRENT_CALLS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error("MAX_CONCURRENT_CALLS must be a positive integer");
  }
  return parsed;
}

export interface QomonConfig {
  qomonApiKey: string;
  qomonApiBaseUrl: string;
}

export interface CronConfig {
  cronSecret: string;
}

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export function hasPublicSupabaseConfig(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() &&
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim(),
  );
}

export function getPublicConfig(): PublicConfig {
  return {
    supabaseUrl: requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
    supabasePublishableKey: requireEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
  };
}

export interface SupabaseAdminConfig {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
}

// Deliberately independent of getServerConfig(): building the admin Supabase
// client only ever needs these two values, and callers (e.g. the login route,
// which must check the admins table on every sign-in attempt) shouldn't be
// forced to also have Twilio configured just to construct it.
export function getSupabaseAdminConfig(): SupabaseAdminConfig {
  return {
    supabaseUrl: requireEnv("NEXT_PUBLIC_SUPABASE_URL"),
    supabaseServiceRoleKey: requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
  };
}

// Also independent of getServerConfig(): the dialer and admin campaign pages
// only check whether a voicemail exists, and shouldn't fail to render just
// because Twilio isn't configured (local development, previews).
export function getVoicemailBucket(): string {
  return process.env.SUPABASE_VOICEMAIL_BUCKET?.trim() || "voicemail";
}

export function getAuthConfig(): AuthConfig {
  return {
    authSessionSecret: requireEnv("AUTH_SESSION_SECRET"),
  };
}

export function getServerConfig(): ServerConfig {
  const publicConfig = getPublicConfig();
  return {
    ...publicConfig,
    appBaseUrl: requireEnv("APP_BASE_URL").replace(/\/$/, ""),
    supabaseServiceRoleKey: requireEnv("SUPABASE_SERVICE_ROLE_KEY"),
    twilioAccountSid: requireEnv("TWILIO_ACCOUNT_SID"),
    twilioApiKeySid: requireEnv("TWILIO_API_KEY_SID"),
    twilioApiKeySecret: requireEnv("TWILIO_API_KEY_SECRET"),
    twilioAuthToken: requireEnv("TWILIO_AUTH_TOKEN"),
    twilioTwimlAppSid: requireEnv("TWILIO_TWIML_APP_SID"),
    twilioPhoneNumber: requireEnv("TWILIO_PHONE_NUMBER"),
    voicemailBucket: getVoicemailBucket(),
    maxConcurrentCalls: getMaxConcurrentCalls(),
  };
}

export function getQomonConfig(): QomonConfig {
  return {
    qomonApiKey: requireEnv("QOMON_API_KEY"),
    qomonApiBaseUrl: process.env.QOMON_API_BASE_URL?.trim() || "https://incoming.qomon.app",
  };
}

export function getCronConfig(): CronConfig {
  return {
    cronSecret: requireEnv("CRON_SECRET"),
  };
}

export interface EventLinks {
  signupUrl: string;
  youthMembershipUrl: string;
  adultMembershipUrl: string;
}

// Baked in as defaults rather than required env so the door screen works out of
// the box, but still overridable without a code change if a link moves.
const DEFAULT_EVENT_SIGNUP_URL = "https://action.qomon.org/3728b90b-rally-for-mike-morrice/";
const DEFAULT_YOUTH_MEMBERSHIP_URL =
  "https://www.greenparty.ca/en/youth-membership-application";
const DEFAULT_ADULT_MEMBERSHIP_URL =
  "https://www.greenparty.ca/en/civicrm/contribute/transact?reset=1&id=131&nid=44856&source=LC26.E.Mike%20Morrice";

// Namespaces every check-in row, so a second event reuses the same tables
// without its attendance being mixed into the first one's.
const DEFAULT_EVENT_KEY = "mike-party-registration";

// The sign-in screen renders these links before any password is involved, so
// they must not depend on EVENT_CHECK_IN_PASSWORD being set. The password
// itself is read directly by the sign-in route, which turns an unset value
// into an explicit "not configured yet" rather than a generic failure.
export function getEventLinks(): EventLinks {
  return {
    signupUrl: process.env.EVENT_SIGNUP_URL?.trim() || DEFAULT_EVENT_SIGNUP_URL,
    youthMembershipUrl:
      process.env.EVENT_YOUTH_MEMBERSHIP_URL?.trim() || DEFAULT_YOUTH_MEMBERSHIP_URL,
    adultMembershipUrl:
      process.env.EVENT_ADULT_MEMBERSHIP_URL?.trim() || DEFAULT_ADULT_MEMBERSHIP_URL,
  };
}

export function getEventKey(): string {
  return process.env.EVENT_CHECK_IN_KEY?.trim() || DEFAULT_EVENT_KEY;
}
