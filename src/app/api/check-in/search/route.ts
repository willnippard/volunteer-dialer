import { requireEventSession } from "@/lib/auth/session";
import { searchForDoor } from "@/lib/check-in/service";
import { SupabaseCheckInRepository } from "@/lib/check-in/supabase-repository";
import { getEventKey } from "@/lib/config";
import { safeErrorResponse } from "@/app/api/http-error";

export async function GET(request: Request) {
  try {
    await requireEventSession();
    const query = new URL(request.url).searchParams.get("q") ?? "";
    const results = await searchForDoor(query, getEventKey(), new SupabaseCheckInRepository());
    return Response.json({ results }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
