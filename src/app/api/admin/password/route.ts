import { NextResponse } from "next/server";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { requireStaffSession } from "@/lib/auth/session";
import { SupabaseStaffRepository } from "@/lib/auth/staff";
import { safeErrorResponse } from "@/app/api/http-error";

const MIN_PASSWORD_LENGTH = 8;

export async function POST(request: Request) {
  try {
    const session = await requireStaffSession();

    const body = (await request.json().catch(() => null)) as
      | { currentPassword?: unknown; newPassword?: unknown }
      | null;
    const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
    const newPassword = typeof body?.newPassword === "string" ? body.newPassword : "";

    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      return NextResponse.json(
        { error: `New password must be at least ${MIN_PASSWORD_LENGTH} characters.` },
        { status: 400 },
      );
    }

    const repository = new SupabaseStaffRepository();
    const staff = await repository.findById(session.staffId);
    if (!staff || !(await verifyPassword(currentPassword, staff.passwordHash))) {
      return NextResponse.json({ error: "Current password is incorrect." }, { status: 401 });
    }

    await repository.updatePassword(staff.id, await hashPassword(newPassword));
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
