import { requireEventSession } from "@/lib/auth/session";
import { addWalkIn } from "@/lib/check-in/service";
import { SupabaseCheckInRepository } from "@/lib/check-in/supabase-repository";
import { getEventKey } from "@/lib/config";
import { safeErrorResponse } from "@/app/api/http-error";

function asString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export async function POST(request: Request) {
  try {
    const session = await requireEventSession();
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;

    const contact = await addWalkIn(
      {
        firstName: asString(body?.firstName),
        lastName: asString(body?.lastName),
        email: asString(body?.email),
        mobile: asString(body?.mobile),
        notes: asString(body?.notes),
      },
      getEventKey(),
      session.name,
      new SupabaseCheckInRepository(),
    );
    return Response.json({ contact }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
