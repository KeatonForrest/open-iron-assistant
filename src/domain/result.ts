// Typed outcomes shared by storage and the MCP layer (spec §09 error codes).
export type UserId = string & { readonly __brand: "UserId" };

export type ErrorCode =
  | "AUTH_REQUIRED"
  | "INVALID_INPUT"
  | "NEEDS_CLARIFICATION"
  | "NOT_FOUND"
  | "VERSION_CONFLICT"
  | "IDEMPOTENCY_CONFLICT"
  | "NO_ACTIVE_PROGRAM"
  | "STALE_PREVIEW"
  | "RATE_LIMITED"
  | "INTERNAL_ERROR";

export type Ok<T> = { ok: true; data: T; warnings: string[] };
export type Fail = { ok: false; code: ErrorCode; message: string; details?: Record<string, unknown> };
export type Result<T> = Ok<T> | Fail;

export const ok = <T>(data: T, warnings: string[] = []): Ok<T> => ({ ok: true, data, warnings });
export const fail = (code: ErrorCode, message: string, details?: Record<string, unknown>): Fail => ({ ok: false, code, message, details });

export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
