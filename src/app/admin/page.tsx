import Link from "next/link";
import { AdminPasswordForm } from "@/components/admin-password-form";
import { CreateCampaignForm } from "@/components/create-campaign-form";
import { PasswordForm } from "@/components/password-form";
import { listAdmins, resolveAdminActor } from "@/lib/auth/admins";
import { AuthorizationError, getSession } from "@/lib/auth/session";
import { listAccessibleCampaigns } from "@/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/lib/campaigns/supabase-repository";
import { hasPublicSupabaseConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  if (!hasPublicSupabaseConfig()) {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Setup needed</p>
          <h1>Connect the call desk.</h1>
          <p>Add the Supabase and Twilio settings described in the README, then reload this page.</p>
        </section>
      </main>
    );
  }

  const session = await getSession();

  if (!session) {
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

  if (session.role !== "admin") {
    return (
      <main className="centered-page">
        <section className="notice-panel">
          <p className="eyebrow">Admin</p>
          <h1>Not authorized.</h1>
          <p>This account isn&rsquo;t an admin.</p>
          <p>
            <Link href="/">Back to the call desk</Link>
          </p>
        </section>
      </main>
    );
  }

  // resolveAdminActor throws if the session's name no longer resolves to an
  // admin row (e.g. the admin was deleted mid-session). Render the same panel
  // as the non-admin branch above rather than a raw Next.js error page.
  let actor;
  try {
    actor = await resolveAdminActor(session);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return (
        <main className="centered-page">
          <section className="notice-panel">
            <p className="eyebrow">Admin</p>
            <h1>Not authorized.</h1>
            <p>{error.message}</p>
            <p>
              <Link href="/">Back to the call desk</Link>
            </p>
          </section>
        </main>
      );
    }
    throw error;
  }

  const [campaigns, allAdmins] = await Promise.all([
    listAccessibleCampaigns(actor, new SupabaseCampaignRepository()),
    actor.isSuperAdmin ? listAdmins() : Promise.resolve([]),
  ]);

  return (
    <main className="centered-page">
      <section className="notice-panel">
        <p className="eyebrow">Admin</p>
        <h1>Change password</h1>
        <AdminPasswordForm />

        <p className="eyebrow">Campaigns</p>
        {campaigns.length > 0 ? (
          <ul className="campaign-list">
            {campaigns.map((campaign) => (
              <li key={campaign.id}>
                <Link href={`/admin/campaigns/${campaign.id}`}>{campaign.name}</Link>
              </li>
            ))}
          </ul>
        ) : (
          <p>You don&rsquo;t manage any campaigns yet.</p>
        )}

        {actor.isSuperAdmin ? <CreateCampaignForm admins={allAdmins} /> : null}

        <p>
          <Link href="/">Back to the call desk</Link>
        </p>
      </section>
    </main>
  );
}
