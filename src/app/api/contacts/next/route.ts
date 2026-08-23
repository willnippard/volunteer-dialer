import { requireVolunteerSession } from "@/lib/auth/session";
import { claimNextContact } from "@/lib/contacts/service";
import { publicContact, SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST() {
  try {
    const user = await requireVolunteerSession();
    const contact = await claimNextContact(user.name, user.campaignId, new SupabaseContactRepository());
    if (!contact) {
      return Response.json({ available: false }, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(
      { contact: publicContact(contact) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
