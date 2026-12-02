import { requireVolunteerSession } from "@/lib/auth/session";
import { countRemainingContacts, skipContact } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/lib/http-error";

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireVolunteerSession();
    const { id } = await params;
    const repository = new SupabaseContactRepository();
    await skipContact(id, user.name, repository);
    // A skip puts the contact back in the queue, so the count goes up again.
    const { remaining } = await countRemainingContacts(user.campaignId, repository);
    return Response.json({ ok: true, remaining }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
