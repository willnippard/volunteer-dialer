// An organization as the app sees it. Secret values never appear here --
// only whether each is set and a hint to tell keys apart. Decrypted secrets
// exist only inside src/lib/organizations/credentials.ts, on their way to a
// Qomon or Twilio client.
export interface Organization {
  id: string;
  name: string;
  slug: string;
  isDefault: boolean;
  qomonBaseUrl: string | null;
  twilioAccountSid: string | null;
  twilioApiKeySid: string | null;
  twilioTwimlAppSid: string | null;
  twilioPhoneNumber: string | null;
  qomonApiKeySet: boolean;
  twilioAuthTokenSet: boolean;
  twilioApiKeySecretSet: boolean;
}

export type OrgRole = "org_admin" | "organizer";

export const PERMISSIONS = [
  "texting_access",
  "texting_send",
  "phonebank_settings",
  "phonebank_launch",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export type PermissionSet = Record<Permission, boolean>;

export interface Membership {
  staffId: string;
  orgId: string;
  role: OrgRole;
  permissions: PermissionSet;
}

export const ALL_PERMISSIONS: PermissionSet = {
  texting_access: true,
  texting_send: true,
  phonebank_settings: true,
  phonebank_launch: true,
};

export const NO_PERMISSIONS: PermissionSet = {
  texting_access: false,
  texting_send: false,
  phonebank_settings: false,
  phonebank_launch: false,
};
