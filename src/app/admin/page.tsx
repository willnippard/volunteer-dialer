import Link from "next/link";
import { AdminHeader } from "@/components/admin-header";
import { AdminNameForm } from "@/components/admin-name-form";
import { AdminPasswordForm } from "@/components/admin-password-form";
import { NotAuthorized } from "@/components/not-authorized";
import { PasswordForm } from "@/components/password-form";
import { PeoplePanel } from "@/components/people-panel";
import { SetupNeededNotice } from "@/components/setup-needed-notice";
import { VolunteersPanel } from "@/components/volunteers-panel";
import { loadStaffPage } from "@/lib/auth/staff-page";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { phonebankUrl } from "@/lib/origins";
import { listPeople } from "@/lib/organizations/people";
import { SupabasePeopleRepository } from "@/lib/organizations/supabase-people-repository";
import { listVolunteerSummaries } from "@/lib/volunteers/admin";
import { SupabaseVolunteerRepository } from "@/lib/volunteers/supabase-repository";

export const dynamic = "force-dynamic";

type TabKey = "account" | "people" | "volunteers";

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

  // Not staff, or removed from this organization (or deleted) while signed
  // in: the same panel either way rather than a raw error page.
  if (state.kind !== "ok") {
    return (
      <NotAuthorized
        eyebrow="Admin"
        message={state.kind === "not-staff" ? "This account isn’t staff." : state.message}
        backHref={phonebankUrl("/")}
        backLabel="Back to Phone Bank"
      />
    );
  }

  const { actor, organization, organizations } = state;
  const isOrgAdmin = actor.role === "org_admin";

  const tabs: { key: TabKey; label: string }[] = [
    { key: "volunteers", label: "Volunteers" },
    ...(isOrgAdmin ? [{ key: "people" as const, label: "People" }] : []),
    { key: "account", label: "Account Settings" },
  ];

  // Someone signed in with a temporary password changes it before anything else.
  const { tab: requestedTab } = await searchParams;
  const activeTab: TabKey = actor.mustChangePassword
    ? "account"
    : tabs.some((item) => item.key === requestedTab)
      ? (requestedTab as TabKey)
      : "volunteers";

  // Loaded only for the tab that shows them.
  const [people, volunteers] = await Promise.all([
    activeTab === "people" && isOrgAdmin ? listPeople(actor, new SupabasePeopleRepository()) : null,
    activeTab === "volunteers" ? listVolunteerSummaries(actor, new SupabaseVolunteerRepository()) : null,
  ]);

  return (
    <main className="admin-shell">
      <AdminHeader title="Admin" actor={actor} organization={organization} organizations={organizations} />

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

          {activeTab === "volunteers" && volunteers ? (
            <>
              <h2>Volunteers</h2>
              <VolunteersPanel key={organization.id} volunteers={volunteers} />
            </>
          ) : null}

          {activeTab === "people" && people ? (
            <>
              <h2>People</h2>
              <p>
                Staff who manage {organization.name}. Org admins can do everything here; organizers run campaigns
                with the permissions you give them.
              </p>
              <PeoplePanel key={organization.id} people={people} selfId={actor.staffId} />
            </>
          ) : null}
        </div>
      </div>
    </main>
  );
}
