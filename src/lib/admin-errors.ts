// One error type for the admin services that manage organizations, people,
// volunteers and rosters, so their routes map failures the same way.
export type AdminServiceErrorCode = "INVALID" | "NOT_FOUND" | "NOT_AUTHORIZED" | "CONFLICT";

const STATUS: Record<AdminServiceErrorCode, number> = {
  INVALID: 400,
  NOT_AUTHORIZED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
};

export class AdminServiceError extends Error {
  constructor(
    public readonly code: AdminServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AdminServiceError";
  }

  get status(): number {
    return STATUS[this.code];
  }
}
