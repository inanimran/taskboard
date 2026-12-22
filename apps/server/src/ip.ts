import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

/**
 * The caller's IP address. With `trustProxy` hops, the trusted proxy appended the client address
 * that many entries from the right of X-Forwarded-For; entries further left are client-controlled
 * and must be ignored. Falls back to the socket address when the header is missing or too short.
 */
export function clientIp(c: Context, trustProxy: number): string {
  if (trustProxy > 0) {
    const hops = c.req
      .header("x-forwarded-for")
      ?.split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (hops && hops.length >= trustProxy) {
      const forwarded = hops[hops.length - trustProxy];
      if (forwarded) return forwarded;
    }
  }
  try {
    return getConnInfo(c).remote.address ?? "unknown";
  } catch {
    // Requests made through app.request() have no socket.
    return "unknown";
  }
}
