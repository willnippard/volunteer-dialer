import Link from "next/link";
import { redirect } from "next/navigation";
import { CreateOrganizationForm, OrganizationIntegrationsForm, WorkInOrganizationButton } from "@/components/platform-forms";
import { SetupNeededNotice } from "@/components/setup-needed-notice";
import { loadStaffPage } from "@/lib/auth/staff-page";
import { getServerConfig, hasPublicSupabaseConfig } from "@/lib/config";
import { getCredentialHints } from "@/lib/organizations/credentials";

export const dynamic = "force-dynamic";

// The platform owner's page: every organization, and the Qomon and Twilio
// credentials each one runs on. Only super admins reach it.
export default async function PlatformPage() {
  if (!hasPublicSupabaseConfig()) return <SetupNeededNotice />;

  const state = await loadStaffPage();
  if (state.kind !== "ok") redirect("/admin");
  const { actor, organizations } = state;
  if (!actor.isSuperAdmin) redirect("/admin");

  const appBaseUrl = getServerConfig().appBaseUrl;
  const hints = await Promise.all(organizations.map((organization) => getCredentialHints(organization.id)));

  return (
    <main className="admin-shell">
      <div className="admin-header">
        <div>
          <p className="eyebrow">Platform</p>
          <h1 className="admin-title">Organizations</h1>
        </div>
        <Link className="back-link" href="/admin">
          Back to dashboard
        </Link>
      </div>

      <div className="admin-grid admin-grid--sections">
        {organizations.map((organization, index) => (
          <section className="admin-card" key={organization.id}>
            <h2>{organization.name}</h2>
            <p className="field-hint">
              Slug <code>{organization.slug}</code>
              {organization.isDefault ? " · default organization" : null}
            </p>
            <WorkInOrganizationButton orgId={organization.id} current={organization.id === actor.orgId} />
            <h3>Integrations</h3>
            <OrganizationIntegrationsForm
              orgId={organization.id}
              isDefault={organization.isDefault}
              values={{
                qomonBaseUrl: organization.qomonBaseUrl ?? "",
                twilioAccountSid: organization.twilioAccountSid ?? "",
                twilioApiKeySid: organization.twilioApiKeySid ?? "",
                twilioTwimlAppSid: organization.twilioTwimlAppSid ?? "",
                twilioPhoneNumber: organization.twilioPhoneNumber ?? "",
              }}
              hints={hints[index]}
            />
            {organization.isDefault ? null : (
              <p className="field-hint">
                Set the TwiML App&rsquo;s Voice request URL to{" "}
                <code>
                  {appBaseUrl}/api/twilio/browser?org={organization.id}
                </code>
              </p>
            )}
          </section>
        ))}

        <section className="admin-card">
          <h2>New organization</h2>
          <CreateOrganizationForm />
          <p className="field-hint">
            Then work in it to add its first org admin under People, and fill in its integrations here.
          </p>
        </section>
      </div>
    </main>
  );
}
