export type ServiceErrorCode =
  | "not_found"
  | "conflict"
  | "invalid"
  | "invalid_credentials"
  /** The account or key stopped working while the request ran. */
  | "unauthorized"
  | "forbidden"
  | "workspace_archived"
  | "stale_write"
  | "idempotency_conflict"
  | "idempotency_gone";

/** Expected, client-attributable failures; the API maps `code` to a status. */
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
