import { NextResponse } from "next/server";
import { AdminServiceError } from "@/lib/admin-errors";
import { requireStaff } from "@/lib/auth/guards";
import { safeErrorResponse } from "@/app/api/http-error";
import {
  renameOrganization,
  updateOrganizationIntegrations,
  type IntegrationsInput,
} from "@/lib/organizations/service";
import { SupabaseOrganizationRepository } from "@/lib/organizations/supabase-repository";
import { isUuid } from "@/lib/uuid";

const INTEGRATION_FIELDS: Array<keyof IntegrationsInput> = [
  "qomonApiKey",
  "qomonBaseUrl",
  "twilioAccountSid",
  "twilioAuthToken",
  "twilioApiKeySid",
  "twilioApiKeySecret",
  "twilioTwimlAppSid",
  "twilioPhoneNumber",
];

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireStaff();
    const { id } = await params;
    if (!isUuid(id)) throw new AdminServiceError("NOT_FOUND", "That organization could not be found.");
    const body = (await request.json().catch(() => null)) as
      | { name?: unknown; integrations?: Record<string, unknown> }
      | null;
    const repository = new SupabaseOrganizationRepository();

    if (typeof body?.name === "string") {
      await renameOrganization(id, body.name, actor, repository);
    }
    if (body?.integrations && typeof body.integrations === "object") {
      const input: IntegrationsInput = {};
      for (const field of INTEGRATION_FIELDS) {
        const value = body.integrations[field];
        if (typeof value === "string" || value === null) input[field] = value;
      }
      await updateOrganizationIntegrations(id, input, actor, repository);
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
