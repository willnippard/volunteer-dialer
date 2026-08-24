import { NextResponse } from "next/server";
import { findAdminByName, updateAdminPassword } from "@/lib/auth/admins";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { requireAdminSession } from "@/lib/auth/session";
import { safeErrorResponse } from "@/lib/http-error";

const MIN_PASSWORD_LENGTH = 8;

export async function POST(request: Request) {
  try {
    const session = await requireAdminSession();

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

    const admin = await findAdminByName(session.name);
    if (!admin || !(await verifyPassword(currentPassword, admin.passwordHash))) {
      return NextResponse.json({ error: "Current password is incorrect." }, { status: 401 });
    }

    await updateAdminPassword(admin.id, await hashPassword(newPassword));
    return NextResponse.json({ ok: true });
  } catch (error) {
    return safeErrorResponse(error);
  }
}
