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
  | "idempotency_gone"
  /** This server keeps no files. */
  | "files_off"
  /** A file is larger than the server or the workspace allows. */
  | "too_large"
  /** The disk or bucket for files has no room left. */
  | "storage_full"
  /** Too many uploads at once; the same request works a little later. */
  | "busy"
  | "unavailable";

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
