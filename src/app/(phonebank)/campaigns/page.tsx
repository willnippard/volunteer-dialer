import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminHeader } from "@/components/admin-header";
import { NotAuthorized } from "@/components/not-authorized";
import { SetupNeededNotice } from "@/components/setup-needed-notice";
import { loadStaffPage } from "@/lib/auth/staff-page";
import { hasPublicSupabaseConfig } from "@/lib/config";
import { suiteUrl } from "@/lib/origins";
import { CreateCampaignForm } from "@/phonebank/components/create-campaign-form";
import { listAccessibleCampaigns } from "@/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";

export const dynamic = "force-dynamic";

type TabKey = "campaigns" | "create";

export default async function CampaignsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string }>;
}) {
  if (!hasPublicSupabaseConfig()) {
    return <SetupNeededNotice />;
  }

  const state = await loadStaffPage();
  if (state.kind === "signed-out") redirect("/");
  if (state.kind !== "ok") {
    return (
      <NotAuthorized
        eyebrow="Phone Bank"
        message={state.kind === "not-staff" ? "This account isn’t staff." : state.message}
        backHref="/"
        backLabel="Back to Phone Bank"
      />
    );
  }

  const { actor, organization, organizations } = state;
  if (actor.mustChangePassword) redirect(suiteUrl("/admin"));

  const canCreate = actor.role === "org_admin";
  const tabs: { key: TabKey; label: string }[] = [
    { key: "campaigns", label: "Campaigns" },
    ...(canCreate ? [{ key: "create" as const, label: "Create a campaign" }] : []),
  ];
  const { tab: requestedTab } = await searchParams;
  const activeTab: TabKey = requestedTab === "create" && canCreate ? "create" : "campaigns";

  const campaigns =
    activeTab === "campaigns" ? await listAccessibleCampaigns(actor, new SupabaseCampaignRepository()) : [];

  return (
    <main className="admin-shell">
      <AdminHeader title="Phone Bank" actor={actor} organization={organization} organizations={organizations} />

      <div className="admin-console">
        <nav className="admin-nav" aria-label="Phone Bank sections">
          {tabs.map((item) => (
            <Link
              key={item.key}
              href={`/campaigns?tab=${item.key}`}
              className={item.key === activeTab ? "is-active" : undefined}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="admin-workspace">
          {activeTab === "campaigns" ? (
            <>
              <h2>Campaigns</h2>
              {campaigns.length > 0 ? (
                <ul className="admin-campaign-list">
                  {campaigns.map((campaign) => (
                    <li key={campaign.id}>
                      <Link href={`/campaigns/${campaign.id}`}>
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

          {activeTab === "create" ? (
            <>
              <h2>Create a campaign</h2>
              <CreateCampaignForm key={organization.id} />
            </>
          ) : null}
        </div>
      </div>
    </main>
  );
}
