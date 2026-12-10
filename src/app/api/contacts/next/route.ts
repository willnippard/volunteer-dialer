import { requireVolunteer, volunteerRef } from "@/phonebank/lib/guards";
import { claimNextContact, countRemainingContacts } from "@/lib/contacts/service";
import { publicContact, SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";

export async function POST() {
  try {
    const context = await requireVolunteer();
    const repository = new SupabaseContactRepository();
    const contact = await claimNextContact(volunteerRef(context), repository);
    // Counted after the claim, so it already excludes the contact just handed out.
    const { remaining } = await countRemainingContacts(context.campaign.id, repository);
    if (!contact) {
      return Response.json({ available: false, remaining }, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json(
      { contact: publicContact(contact), remaining },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
