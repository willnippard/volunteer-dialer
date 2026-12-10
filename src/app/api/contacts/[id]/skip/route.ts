import { requireVolunteerIdentity } from "@/phonebank/lib/guards";
import { countRemainingContacts, skipContact } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { ref } = await requireVolunteerIdentity();
    const { id } = await params;
    const repository = new SupabaseContactRepository();
    await skipContact(id, ref, repository);
    // A skip puts the contact back in the queue, so the count goes up again.
    const { remaining } = await countRemainingContacts(ref.campaignId, repository);
    return Response.json({ ok: true, remaining }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
