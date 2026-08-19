export interface PublicConfig {
  supabaseUrl: string;
  supabasePublishableKey: string;
}

export interface AuthConfig {
  dialerPassword: string;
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
  voicemailObject: string;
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

export function getAuthConfig(): AuthConfig {
  return {
    dialerPassword: requireEnv("DIALER_PASSWORD"),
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
    voicemailBucket: process.env.SUPABASE_VOICEMAIL_BUCKET?.trim() || "voicemail",
    voicemailObject: process.env.SUPABASE_VOICEMAIL_OBJECT?.trim() || "central.mp3",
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
