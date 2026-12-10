import { requireVolunteerSession } from "@/lib/auth/session";
import { listSupportLevels } from "@/lib/contacts/service";
import { SupabaseContactRepository } from "@/lib/contacts/supabase-repository";
import { safeErrorResponse } from "@/app/api/http-error";

export async function GET() {
  try {
    const session = await requireVolunteerSession();
    const options = await listSupportLevels(session.orgId, new SupabaseContactRepository());
    return Response.json(
      { labels: options.map((option) => option.label) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
