import { NextResponse } from "next/server";
import { verifyPassword } from "@/lib/auth/password";
import { createSessionToken, SESSION_COOKIE_NAME, sessionCookieOptions, type SessionClaims } from "@/lib/auth/session";
import { SupabaseStaffRepository } from "@/lib/auth/staff";
import { findCampaignIdForVolunteerPassword } from "@/phonebank/lib/campaigns/service";
import { SupabaseCampaignRepository } from "@/phonebank/lib/campaigns/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";
import { SupabaseOrganizationRepository } from "@/lib/organizations/supabase-repository";
import { resolveVolunteerSignIn, VolunteerServiceError } from "@/lib/volunteers/service";
import { SupabaseVolunteerRepository } from "@/lib/volunteers/supabase-repository";

const INCORRECT_PASSWORD = "Incorrect password.";

function signedIn(claims: SessionClaims, body: Record<string, unknown>) {
  const { token, maxAgeSeconds } = createSessionToken(claims);
  const response = NextResponse.json(body);
  response.cookies.set(SESSION_COOKIE_NAME, token, sessionCookieOptions(maxAgeSeconds));
  return response;
}

export async function POST(request: Request) {
  try {
    const body = (await request.json().catch(() => null)) as
      | { password?: unknown; name?: unknown; volunteerId?: unknown; createNew?: unknown }
      | null;
    const password = typeof body?.password === "string" ? body.password : "";
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const volunteerId = typeof body?.volunteerId === "string" ? body.volunteerId : undefined;
    const createNew = body?.createNew === true;

    if (!name) {
      return NextResponse.json({ error: "Enter your name." }, { status: 401 });
    }
    if (!password) {
      return NextResponse.json({ error: INCORRECT_PASSWORD }, { status: 401 });
    }

    // A name that matches a staff member is checked only against their own
    // password -- it never falls back to a campaign password, since that
    // would let anyone sign in as that person.
    const staff = await new SupabaseStaffRepository().findByName(name);
    if (staff) {
      if (!(await verifyPassword(password, staff.passwordHash))) {
        return NextResponse.json({ error: INCORRECT_PASSWORD }, { status: 401 });
      }
      const organizations = new SupabaseOrganizationRepository();
      const memberships = await organizations.listMemberships(staff.id);
      // Start in the first organization they belong to (they can switch from
      // the nav); a super admin who belongs to none starts in the default.
      const orgId =
        memberships[0]?.orgId ?? (staff.isSuperAdmin ? (await organizations.findDefault())?.id : undefined);
      if (!orgId) {
        return NextResponse.json(
          { error: "Your account isn't part of an organization yet. Ask an org admin to add you." },
          { status: 401 },
        );
      }
      return signedIn(
        { role: "staff", staffId: staff.id, orgId, name: staff.name },
        { ok: true, role: "staff" },
      );
    }

    const campaigns = new SupabaseCampaignRepository();
    const campaignId = await findCampaignIdForVolunteerPassword(password, campaigns);
    const campaign = campaignId ? await campaigns.findById(campaignId) : null;
    if (!campaign) {
      return NextResponse.json({ error: INCORRECT_PASSWORD }, { status: 401 });
    }

    const result = await resolveVolunteerSignIn(
      { campaign, typedName: name, chosenVolunteerId: volunteerId, createNew },
      new SupabaseVolunteerRepository(),
    );
    // Not signed in yet: the form shows these and posts again with a pick.
    if (result.status === "choose-name") {
      return NextResponse.json(result);
    }

    return signedIn(
      {
        role: "volunteer",
        volunteerId: result.volunteer.id,
        campaignId: campaign.id,
        orgId: campaign.orgId,
        name: result.volunteer.displayName,
      },
      { ok: true, role: "volunteer", name: result.volunteer.displayName, campaignSlug: campaign.slug },
    );
  } catch (error) {
    if (error instanceof VolunteerServiceError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return safeErrorResponse(error);
  }
}
