import { requireEventSession } from "@/lib/auth/session";
import { checkInPeople } from "@/lib/check-in/service";
import { SupabaseCheckInRepository } from "@/lib/check-in/supabase-repository";
import { getEventKey } from "@/lib/config";
import { safeErrorResponse } from "@/app/api/http-error";

export async function POST(request: Request) {
  try {
    // The staffer's name comes from the session they signed in with, not from
    // the request body -- attribution shouldn't be something a client can set.
    const session = await requireEventSession();
    const body = (await request.json().catch(() => null)) as { contactIds?: unknown } | null;
    const contactIds = Array.isArray(body?.contactIds)
      ? body.contactIds.filter((id): id is string => typeof id === "string")
      : [];

    const result = await checkInPeople(
      getEventKey(),
      contactIds,
      session.name,
      new SupabaseCheckInRepository(),
    );
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
