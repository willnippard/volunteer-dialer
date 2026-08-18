import { AuthorizationError } from "@/lib/auth/approved-user";
import { CallServiceError } from "@/lib/calls/service";

export function safeErrorResponse(error: unknown): Response {
  if (error instanceof AuthorizationError) {
    return Response.json({ error: error.message }, { status: 401 });
  }
  if (error instanceof CallServiceError) {
    const status = error.code === "CALL_NOT_FOUND" ? 404 : error.code === "CALL_NOT_READY" ? 409 : 400;
    return Response.json({ error: error.message }, { status });
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = String(error.message);
    if (message.includes("USER_ALREADY_ACTIVE")) {
      return Response.json({ error: "Finish your current call before starting another." }, { status: 409 });
    }
    if (message.includes("GLOBAL_CALL_LIMIT")) {
      return Response.json({ error: "All call lines are currently in use. Try again shortly." }, { status: 409 });
    }
  }
  return Response.json({ error: "The call desk could not complete that request." }, { status: 500 });
}
