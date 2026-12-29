export type ServiceErrorCode =
  | "not_found"
  | "conflict"
  | "invalid"
  | "invalid_credentials"
  | "forbidden"
  | "workspace_archived"
  | "stale_write"
  | "idempotency_conflict"
  | "idempotency_gone";

/** Expected, client-attributable failures; the API maps `code` to 404, 409, 400, 403 or 409. */
export class ServiceError extends Error {
  constructor(
    readonly code: ServiceErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ServiceError";
  }
}
