import { AdminServiceError } from "@/lib/admin-errors";
import { AuthorizationError, ForbiddenError } from "@/lib/auth/session";
import { CallServiceError } from "@/phonebank/lib/calls/service";
import { CampaignServiceError } from "@/phonebank/lib/campaigns/service";
import { VoicemailServiceError } from "@/phonebank/lib/campaigns/voicemail-service";
import { CheckInServiceError } from "@/lib/check-in/service";
import { ContactServiceError } from "@/lib/contacts/service";

export function safeErrorResponse(error: unknown): Response {
  if (error instanceof AuthorizationError) {
    return Response.json({ error: error.message }, { status: 401 });
  }
  if (error instanceof ForbiddenError) {
    return Response.json({ error: error.message }, { status: 403 });
  }
  if (error instanceof AdminServiceError) {
    return Response.json({ error: error.message }, { status: error.status });
  }
  if (error instanceof CallServiceError) {
    const status = error.code === "CALL_NOT_FOUND" ? 404 : error.code === "CALL_NOT_READY" ? 409 : 400;
    return Response.json({ error: error.message }, { status });
  }
  if (error instanceof CheckInServiceError) {
    return Response.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof ContactServiceError) {
    return Response.json({ error: error.message }, { status: 400 });
  }
  if (error instanceof CampaignServiceError) {
    const status =
      error.code === "NOT_AUTHORIZED" ? 403 : error.code === "CAMPAIGN_NOT_FOUND" ? 404 : 400;
    return Response.json({ error: error.message }, { status });
  }
  if (error instanceof VoicemailServiceError) {
    return Response.json({ error: error.message }, { status: error.code === "VOICEMAIL_NOT_FOUND" ? 404 : 400 });
  }
  if (error && typeof error === "object" && "message" in error) {
    const message = String(error.message);
    if (message.includes("USER_ALREADY_ACTIVE")) {
      return Response.json({ error: "Finish your current call before starting another." }, { status: 409 });
    }
    if (message.includes("GLOBAL_CALL_LIMIT")) {
      return Response.json({ error: "All call lines are currently in use. Try again shortly." }, { status: 409 });
    }
    if (message.includes("CONTACT_NOT_FOUND") || message.includes("CONTACT_CAMPAIGN_MISMATCH")) {
      return Response.json({ error: "That contact is no longer available." }, { status: 404 });
    }
  }
  return Response.json({ error: "The call desk could not complete that request." }, { status: 500 });
}
