import Link from "next/link";
import { redirect } from "next/navigation";
import {
  CreateOrganizationForm,
  OrganizationIntegrationsForm,
  OrganizationPicker,
  WorkInOrganizationButton,
} from "@/components/platform-forms";
import { SetupNeededNotice } from "@/components/setup-needed-notice";
import { loadStaffPage } from "@/lib/auth/staff-page";
import { getServerConfig, hasPublicSupabaseConfig } from "@/lib/config";
import { getCredentialHints } from "@/lib/organizations/credentials";

export const dynamic = "force-dynamic";

// The platform owner's page: one organization at a time, picked from a
// dropdown, with the Qomon and Twilio credentials it runs on -- or the form
// for a new one. Only super admins reach it.
export default async function PlatformPage({ searchParams }: { searchParams: Promise<{ org?: string }> }) {
  if (!hasPublicSupabaseConfig()) return <SetupNeededNotice />;

  const state = await loadStaffPage();
  if (state.kind !== "ok") redirect("/admin");
  const { actor, organizations } = state;
  if (!actor.isSuperAdmin) redirect("/admin");

  // Starts on the organization being worked in.
  const { org: requested } = await searchParams;
  const creating = requested === "new";
  const organization = creating
    ? null
    : (organizations.find((org) => org.id === requested) ??
      organizations.find((org) => org.id === actor.orgId) ??
      organizations[0] ??
      null);
  const hints = organization ? await getCredentialHints(organization.id) : null;
  const appBaseUrl = getServerConfig().appBaseUrl;

  return (
    <main className="admin-shell">
      <div className="admin-header">
        <div>
          <p className="eyebrow">Platform</p>
          <h1 className="admin-title">Organizations</h1>
        </div>
        <div className="admin-header__tools">
          <OrganizationPicker
            organizations={organizations.map((org) => ({ id: org.id, name: org.name, isDefault: org.isDefault }))}
            selected={organization ? organization.id : "new"}
          />
          <Link className="back-link" href="/admin">
            Back to dashboard
          </Link>
        </div>
      </div>

      <section className="admin-card platform-panel">
        {organization && hints ? (
          <>
            <div className="platform-panel__head">
              <div>
                <h2>{organization.name}</h2>
                <p className="field-hint">
                  Slug <code>{organization.slug}</code>
                  {organization.isDefault ? " · default organization" : null}
                </p>
              </div>
              <WorkInOrganizationButton orgId={organization.id} current={organization.id === actor.orgId} />
            </div>

            <h3>Integrations</h3>
            <OrganizationIntegrationsForm
              key={organization.id}
              orgId={organization.id}
              isDefault={organization.isDefault}
              values={{
                qomonBaseUrl: organization.qomonBaseUrl ?? "",
                twilioAccountSid: organization.twilioAccountSid ?? "",
                twilioApiKeySid: organization.twilioApiKeySid ?? "",
                twilioTwimlAppSid: organization.twilioTwimlAppSid ?? "",
                twilioPhoneNumber: organization.twilioPhoneNumber ?? "",
              }}
              hints={hints}
            />
            {organization.isDefault ? null : (
              <p className="field-hint">
                Set the TwiML App&rsquo;s Voice request URL to{" "}
                <code className="platform-url">
                  {appBaseUrl}/api/twilio/browser?org={organization.id}
                </code>
              </p>
            )}
          </>
        ) : (
          <>
            <h2>New organization</h2>
            <CreateOrganizationForm />
            <p className="field-hint">
              Once it&rsquo;s created, fill in its integrations here, then work in it to add its first org admin under
              People.
            </p>
          </>
        )}
      </section>
    </main>
  );
}
