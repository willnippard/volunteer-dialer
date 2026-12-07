import { describe, expect, it } from "vitest";
import {
  OrganizationNotConfiguredError,
  resolveQomonCredentials,
  resolveTwilioCredentials,
  type CredentialRow,
} from "@/lib/organizations/credentials";

const emptyRow: CredentialRow = {
  is_default: false,
  qomon_api_key_enc: null,
  qomon_base_url: null,
  twilio_account_sid: null,
  twilio_auth_token_enc: null,
  twilio_api_key_sid: null,
  twilio_api_key_secret_enc: null,
  twilio_twiml_app_sid: null,
  twilio_phone_number: null,
};

const fullRow: CredentialRow = {
  is_default: false,
  qomon_api_key_enc: "enc:org-qomon",
  qomon_base_url: "https://qomon.example",
  twilio_account_sid: "AC-org",
  twilio_auth_token_enc: "enc:org-token",
  twilio_api_key_sid: "SK-org",
  twilio_api_key_secret_enc: "enc:org-secret",
  twilio_twiml_app_sid: "AP-org",
  twilio_phone_number: "+16135550000",
};

const env = {
  QOMON_API_KEY: "env-qomon",
  QOMON_API_BASE_URL: "https://env-qomon.example",
  TWILIO_ACCOUNT_SID: "AC-env",
  TWILIO_AUTH_TOKEN: "env-token",
  TWILIO_API_KEY_SID: "SK-env",
  TWILIO_API_KEY_SECRET: "env-secret",
  TWILIO_TWIML_APP_SID: "AP-env",
  TWILIO_PHONE_NUMBER: "+16135559999",
};

const decrypt = (stored: string) => stored.replace(/^enc:/, "");

describe("resolveQomonCredentials", () => {
  it("uses an organization's own stored key", () => {
    expect(resolveQomonCredentials(fullRow, env, decrypt)).toEqual({
      apiKey: "org-qomon",
      baseUrl: "https://qomon.example",
    });
  });

  it("never lends the deployment's key to an organization that isn't the default", () => {
    expect(resolveQomonCredentials(emptyRow, env, decrypt)).toBeNull();
  });

  it("falls back to the env for the default organization", () => {
    expect(resolveQomonCredentials({ ...emptyRow, is_default: true }, env, decrypt)).toEqual({
      apiKey: "env-qomon",
      baseUrl: "https://env-qomon.example",
    });
  });

  it("prefers the default organization's stored key over the env", () => {
    expect(resolveQomonCredentials({ ...fullRow, is_default: true }, env, decrypt)?.apiKey).toBe("org-qomon");
  });

  it("uses Qomon's public host when no base URL is set anywhere", () => {
    expect(resolveQomonCredentials({ ...emptyRow, qomon_api_key_enc: "enc:k" }, {}, decrypt)?.baseUrl).toBe(
      "https://incoming.qomon.app",
    );
  });
});

describe("resolveTwilioCredentials", () => {
  it("uses an organization's own subaccount", () => {
    expect(resolveTwilioCredentials(fullRow, env, decrypt)).toEqual({
      accountSid: "AC-org",
      apiKeySid: "SK-org",
      apiKeySecret: "org-secret",
      authToken: "org-token",
      twimlAppSid: "AP-org",
      phoneNumber: "+16135550000",
    });
  });

  it("refuses to call through the deployment's account for an organization that isn't the default", () => {
    expect(() => resolveTwilioCredentials(emptyRow, env, decrypt)).toThrow(OrganizationNotConfiguredError);
  });

  it("names what's missing", () => {
    expect(() => resolveTwilioCredentials({ ...fullRow, twilio_phone_number: null }, env, decrypt)).toThrow(
      /phoneNumber/,
    );
  });

  it("fills the default organization's gaps from the env field by field", () => {
    const credentials = resolveTwilioCredentials(
      { ...emptyRow, is_default: true, twilio_phone_number: "+16135550000" },
      env,
      decrypt,
    );
    expect(credentials.phoneNumber).toBe("+16135550000");
    expect(credentials.accountSid).toBe("AC-env");
    expect(credentials.authToken).toBe("env-token");
  });
});
