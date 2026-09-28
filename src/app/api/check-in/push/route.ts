import { requireEventSession } from "@/lib/auth/session";
import { pushCheckInsToQomon } from "@/lib/check-in/service";
import { SupabaseCheckInRepository } from "@/lib/check-in/supabase-repository";
import { getEventKey } from "@/lib/config";
import { safeErrorResponse } from "@/lib/http-error";
import { createQomonClient } from "@/lib/qomon/client";

// Called by the door screen after each check-in and by its retry timer. Every
// per-person failure is recorded on the row rather than thrown, so this answers
// 200 with counts even when Qomon is unhappy -- the door must not see an error
// it cannot act on.
export async function POST() {
  try {
    await requireEventSession();
    const result = await pushCheckInsToQomon(
      getEventKey(),
      new SupabaseCheckInRepository(),
      createQomonClient(),
    );
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
