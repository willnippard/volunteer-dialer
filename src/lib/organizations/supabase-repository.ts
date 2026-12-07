import type { Membership, Organization, OrgRole, PermissionSet } from "@/lib/organizations/domain";
import type { OrganizationAdminRepository, OrganizationSettingsPatch } from "@/lib/organizations/service";
import { createAdminSupabaseClient } from "@/lib/supabase/admin";

interface OrganizationRow {
  id: string;
  name: string;
  slug: string;
  is_default: boolean;
  qomon_base_url: string | null;
  qomon_api_key_enc: string | null;
  twilio_account_sid: string | null;
  twilio_auth_token_enc: string | null;
  twilio_api_key_sid: string | null;
  twilio_api_key_secret_enc: string | null;
  twilio_twiml_app_sid: string | null;
  twilio_phone_number: string | null;
}

// The encrypted columns are selected only to report whether each is set; the
// ciphertext itself is read by credentials.ts and nowhere else.
const ORGANIZATION_COLUMNS =
  "id, name, slug, is_default, qomon_base_url, qomon_api_key_enc, twilio_account_sid, twilio_auth_token_enc, twilio_api_key_sid, twilio_api_key_secret_enc, twilio_twiml_app_sid, twilio_phone_number";

function toOrganization(row: OrganizationRow): Organization {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    isDefault: row.is_default,
    qomonBaseUrl: row.qomon_base_url,
    twilioAccountSid: row.twilio_account_sid,
    twilioApiKeySid: row.twilio_api_key_sid,
    twilioTwimlAppSid: row.twilio_twiml_app_sid,
    twilioPhoneNumber: row.twilio_phone_number,
    qomonApiKeySet: Boolean(row.qomon_api_key_enc),
    twilioAuthTokenSet: Boolean(row.twilio_auth_token_enc),
    twilioApiKeySecretSet: Boolean(row.twilio_api_key_secret_enc),
  };
}

interface MembershipRow {
  staff_id: string;
  org_id: string;
  role: OrgRole;
  texting_access: boolean;
  texting_send: boolean;
  phonebank_settings: boolean;
  phonebank_launch: boolean;
}

const MEMBERSHIP_COLUMNS =
  "staff_id, org_id, role, texting_access, texting_send, phonebank_settings, phonebank_launch";

function toMembership(row: MembershipRow): Membership {
  return {
    staffId: row.staff_id,
    orgId: row.org_id,
    role: row.role,
    permissions: {
      texting_access: row.texting_access,
      texting_send: row.texting_send,
      phonebank_settings: row.phonebank_settings,
      phonebank_launch: row.phonebank_launch,
    },
  };
}

export interface OrganizationRepository {
  findById(id: string): Promise<Organization | null>;
  findDefault(): Promise<Organization | null>;
  findBySlug(slug: string): Promise<Organization | null>;
  listAll(): Promise<Organization[]>;
  findMembership(staffId: string, orgId: string): Promise<Membership | null>;
  listMemberships(staffId: string): Promise<Membership[]>;
}

export class SupabaseOrganizationRepository implements OrganizationRepository, OrganizationAdminRepository {
  private readonly admin = createAdminSupabaseClient();

  async findById(id: string): Promise<Organization | null> {
    const { data, error } = await this.admin
      .from("organizations")
      .select(ORGANIZATION_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? toOrganization(data as OrganizationRow) : null;
  }

  async findDefault(): Promise<Organization | null> {
    const { data, error } = await this.admin
      .from("organizations")
      .select(ORGANIZATION_COLUMNS)
      .eq("is_default", true)
      .maybeSingle();
    if (error) throw error;
    return data ? toOrganization(data as OrganizationRow) : null;
  }

  async findBySlug(slug: string): Promise<Organization | null> {
    const { data, error } = await this.admin
      .from("organizations")
      .select(ORGANIZATION_COLUMNS)
      .eq("slug", slug)
      .maybeSingle();
    if (error) throw error;
    return data ? toOrganization(data as OrganizationRow) : null;
  }

  async listAll(): Promise<Organization[]> {
    const { data, error } = await this.admin
      .from("organizations")
      .select(ORGANIZATION_COLUMNS)
      .order("name");
    if (error) throw error;
    return ((data || []) as OrganizationRow[]).map(toOrganization);
  }

  async findMembership(staffId: string, orgId: string): Promise<Membership | null> {
    const { data, error } = await this.admin
      .from("org_memberships")
      .select(MEMBERSHIP_COLUMNS)
      .eq("staff_id", staffId)
      .eq("org_id", orgId)
      .maybeSingle();
    if (error) throw error;
    return data ? toMembership(data as MembershipRow) : null;
  }

  async listMemberships(staffId: string): Promise<Membership[]> {
    const { data, error } = await this.admin
      .from("org_memberships")
      .select(MEMBERSHIP_COLUMNS)
      .eq("staff_id", staffId);
    if (error) throw error;
    return ((data || []) as MembershipRow[]).map(toMembership);
  }

  async create(name: string, slug: string): Promise<Organization> {
    const { data, error } = await this.admin
      .from("organizations")
      .insert({ name, slug })
      .select(ORGANIZATION_COLUMNS)
      .single();
    if (error || !data) throw error || new Error("Organization insert returned no record");
    return toOrganization(data as OrganizationRow);
  }

  async rename(id: string, name: string): Promise<void> {
    const { error } = await this.admin.from("organizations").update({ name }).eq("id", id);
    if (error) throw error;
  }

  async updateSettings(id: string, patch: OrganizationSettingsPatch): Promise<void> {
    const columns: Record<string, string | null> = {};
    const map: Record<keyof OrganizationSettingsPatch, string> = {
      qomonApiKeyEnc: "qomon_api_key_enc",
      qomonBaseUrl: "qomon_base_url",
      twilioAccountSid: "twilio_account_sid",
      twilioAuthTokenEnc: "twilio_auth_token_enc",
      twilioApiKeySid: "twilio_api_key_sid",
      twilioApiKeySecretEnc: "twilio_api_key_secret_enc",
      twilioTwimlAppSid: "twilio_twiml_app_sid",
      twilioPhoneNumber: "twilio_phone_number",
    };
    for (const [field, value] of Object.entries(patch) as Array<[keyof OrganizationSettingsPatch, string | null]>) {
      columns[map[field]] = value;
    }
    const { error } = await this.admin.from("organizations").update(columns).eq("id", id);
    if (error) throw error;
  }
}

export function permissionsFromRow(row: Partial<PermissionSet>): PermissionSet {
  return {
    texting_access: Boolean(row.texting_access),
    texting_send: Boolean(row.texting_send),
    phonebank_settings: Boolean(row.phonebank_settings),
    phonebank_launch: Boolean(row.phonebank_launch),
  };
}
