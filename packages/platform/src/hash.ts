import { createHash } from "node:crypto";

/** SHA-256 hex digest of a raw secret; secrets are stored and looked up by this hash only. */
export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}
