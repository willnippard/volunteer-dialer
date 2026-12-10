import Link from "next/link";
import { AdminNameForm } from "@/components/admin-name-form";
import { AdminPasswordForm } from "@/components/admin-password-form";
import { CreateCampaignForm } from "@/phonebank/components/create-campaign-form";
import { OrgSwitcher } from "@/components/org-switcher";
import { PasswordForm } from "@/components/password-form";
import { PeoplePanel } from "@/components/people-panel";
import { SetupNeededNotice } from "@/components/setup-needed-notice";
import { VolunteersPanel } from "@/components/volunteers-panel";
import { loadStaffPage } from "@/lib/auth/staff-page";
import { listAccessibleCampaigns } from "@/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { listPeople } from "@/lib/organizations/people";
import { SupabasePeopleRepository } from "@/lib/organizations/supabase-people-repository";
import { listVolunteerSummaries } from "@/lib/volunteers/admin";
import { SupabaseVolunteerRepository } from "@/lib/volunteers/supabase-repository";

export const dynamic = "force-dynamic";

type TabKey = "account" | "campaigns" | "create" | "people" | "volunteers";

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  if (!hasPublicSupabaseConfig()) {
    return <SetupNeededNotice />;
  }

  const state = await loadStaffPage();

  if (state.kind === "signed-out") {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Admin</p>
          <h1>Sign in</h1>
          <PasswordForm />
        </section>
      </main>
    );
  }

  if (state.kind === "not-staff") {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Admin</p>
          <h1>Not authorized.</h1>
          <p>This account isn&rsquo;t staff.</p>
          <p>
            <Link className="back-link" href="/">Back to the call desk</Link>
          </p>
        </section>
      </main>
    );
  }

  // The staff member was removed from this organization (or deleted) while
  // signed in: the same panel as above rather than a raw error page.
  if (state.kind === "not-authorized") {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Admin</p>
          <h1>Not authorized.</h1>
          <p>{state.message}</p>
          <p>
            <Link className="back-link" href="/">Back to the call desk</Link>
          </p>
        </section>
      </main>
    );
  }

  const { actor, organization, organizations } = state;
  const campaigns = await listAccessibleCampaigns(actor, new SupabaseCampaignRepository());
  const canCreate = actor.role === "org_admin";

  const isOrgAdmin = actor.role === "org_admin";

  const tabs: { key: TabKey; label: string }[] = [
    { key: "account", label: "Account Settings" },
    { key: "campaigns", label: "Campaigns" },
    ...(canCreate ? [{ key: "create" as const, label: "Create a campaign" }] : []),
    { key: "volunteers", label: "Volunteers" },
    ...(isOrgAdmin ? [{ key: "people" as const, label: "People" }] : []),
  ];

  // Someone signed in with a temporary password changes it before anything else.
  const { tab: requestedTab } = await searchParams;
  const activeTab: TabKey = actor.mustChangePassword
    ? "account"
    : tabs.some((item) => item.key === requestedTab)
      ? (requestedTab as TabKey)
      : "campaigns";

  // Loaded only for the tab that shows them.
  const [people, volunteers] = await Promise.all([
    activeTab === "people" && isOrgAdmin ? listPeople(actor, new SupabasePeopleRepository()) : null,
    activeTab === "volunteers" ? listVolunteerSummaries(actor, new SupabaseVolunteerRepository()) : null,
  ]);

  return (
    <main className="admin-shell">
      <div className="admin-header">
        <div>
          <p className="eyebrow">{organization.name}</p>
          <h1 className="admin-title">Dashboard</h1>
        </div>
        <div className="admin-header__tools">
          {actor.isSuperAdmin ? (
            <Link className="back-link" href="/platform">
              Platform: all organizations
            </Link>
          ) : null}
          {organizations.length > 1 ? (
            <OrgSwitcher
              organizations={organizations.map((org) => ({ id: org.id, name: org.name }))}
              currentOrgId={organization.id}
            />
          ) : null}
        </div>
      </div>

      {actor.mustChangePassword ? (
        <p className="admin-demo-note">
          You signed in with a temporary password. Choose your own below before doing anything else.
        </p>
      ) : null}

      <div className="admin-console">
        <nav className="admin-nav" aria-label="Admin sections">
          {tabs.map((item) => (
            <Link
              key={item.key}
              href={`/admin?tab=${item.key}`}
              className={item.key === activeTab ? "is-active" : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="admin-workspace">
          {activeTab === "account" ? (
            <>
              <h2>Account Settings</h2>
              <p className="eyebrow">Name</p>
              <AdminNameForm name={actor.name} />
              <p className="eyebrow">Password</p>
              <AdminPasswordForm />
            </>
          ) : null}

          {activeTab === "campaigns" ? (
            <>
              <h2>Campaigns</h2>
              {campaigns.length > 0 ? (
                <ul className="admin-campaign-list">
                  {campaigns.map((campaign) => (
                    <li key={campaign.id}>
                      <Link href={`/admin/campaigns/${campaign.id}`}>
                        {campaign.name}
                        <span aria-hidden="true">&rarr;</span>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>{organization.name} doesn&rsquo;t have any campaigns yet.</p>
              )}
            </>
          ) : null}

          {activeTab === "create" && canCreate ? (
            <>
              <h2>Create a campaign</h2>
              <CreateCampaignForm />
            </>
          ) : null}

          {activeTab === "volunteers" && volunteers ? (
            <>
              <h2>Volunteers</h2>
              <VolunteersPanel volunteers={volunteers} />
            </>
          ) : null}

          {activeTab === "people" && people ? (
            <>
              <h2>People</h2>
              <p>
                Staff who manage {organization.name}. Org admins can do everything here; organizers run campaigns
                with the permissions you give them.
              </p>
              <PeoplePanel people={people} selfId={actor.staffId} />
            </>
          ) : null}
        </div>
      </div>
    </main>
  );
}
