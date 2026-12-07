import { resolveStaffActor, type StaffActor } from "@/lib/auth/guards";
import { AuthorizationError, getSession } from "@/lib/auth/session";
import type { Organization } from "@/lib/organizations/domain";
import { SupabaseOrganizationRepository } from "@/lib/organizations/supabase-repository";

// What an admin page needs to decide what to render, without throwing: pages
// show a sign-in form or a "not authorized" panel rather than an error page.
export type StaffPageState =
  | { kind: "signed-out" }
  | { kind: "not-staff" }
  | { kind: "not-authorized"; message: string }
  | { kind: "ok"; actor: StaffActor; organization: Organization; organizations: Organization[] };

export async function loadStaffPage(): Promise<StaffPageState> {
  const session = await getSession();
  if (!session) return { kind: "signed-out" };
  if (session.role !== "staff") return { kind: "not-staff" };

  let actor: StaffActor;
  try {
    actor = await resolveStaffActor(session);
  } catch (error) {
    if (error instanceof AuthorizationError) return { kind: "not-authorized", message: error.message };
    throw error;
  }

  const repository = new SupabaseOrganizationRepository();
  const all = await repository.listAll();
  const memberOf = new Set((await repository.listMemberships(actor.staffId)).map((m) => m.orgId));
  // A super admin can switch into any organization; everyone else into the
  // ones they belong to.
  const organizations = actor.isSuperAdmin ? all : all.filter((org) => memberOf.has(org.id));
  const organization = all.find((org) => org.id === actor.orgId);
  if (!organization) return { kind: "not-authorized", message: "That organization no longer exists." };

  return { kind: "ok", actor, organization, organizations };
}
