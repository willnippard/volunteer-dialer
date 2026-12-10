import { requireSession } from "@/lib/auth/session";
import { safeErrorResponse } from "@/app/api/http-error";
import { createVoiceToken } from "@/lib/twilio/token";

export async function POST() {
  try {
    const user = await requireSession();
    return Response.json(
      { token: await createVoiceToken(user.id, user.orgId) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return safeErrorResponse(error);
  }
}
