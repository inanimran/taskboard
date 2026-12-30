import type { Context } from "hono";
import { ApiError } from "./http";

export type BodyLimit = {
  maxBytes: number;
  /** For the whole body, so that sending it one byte at a time does not help. */
  timeoutMs: number;
};

/** For requests without a sign-in: a name, a password and a code fit many times over. */
export const PUBLIC_BODY: BodyLimit = { maxBytes: 64 * 1024, timeoutMs: 10_000 };
export const MCP_BODY: BodyLimit = { maxBytes: 1024 * 1024, timeoutMs: 30_000 };
export const ACCOUNT_BODY: BodyLimit = { maxBytes: 1024 * 1024, timeoutMs: 30_000 };
// A save sends the old and new text together. Each text may be 200,000 characters and each
// character may take up to 6 bytes in JSON, so two texts need 2.4 MB plus room for the rest.
export const API_BODY: BodyLimit = { maxBytes: 3 * 1024 * 1024, timeoutMs: 30_000 };

const tooLarge = () => new ApiError(413, "payload_too_large", "Request body too large");
const tooSlow = () => new ApiError(408, "request_timeout", "The request took too long to arrive");

/** After these the rest of the body is still on its way, so the connection cannot be used again. */
export const endsConnection = (status: number): boolean => status === 408 || status === 413;

/** Reads the whole body; null when the request has none. */
export async function readBody(
  req: Request,
  { maxBytes, timeoutMs }: BodyLimit,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const announced = req.headers.get("content-length");
  if (announced === "0" || !req.body) return null;
  if (announced !== null && Number(announced) > maxBytes) throw tooLarge();
  const reader = req.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(tooSlow()), timeoutMs);
  });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw tooLarge();
      chunks.push(value);
    }
  } catch (err) {
    void reader.cancel().catch(() => {});
    if (err instanceof ApiError) throw err;
    // Whoever sent it went away in the middle; nobody reads this answer.
    throw new ApiError(400, "invalid", "The request did not arrive completely");
  } finally {
    clearTimeout(timer);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

/** The same request with a body that has already arrived. */
export function withBody(req: Request, body: Uint8Array<ArrayBuffer>): Request {
  return new Request(req.url, { method: req.method, headers: req.headers, signal: req.signal, body });
}

/**
 * Reads the body for the routes behind. True when the sign-in has to be checked again: until the last
 * byte of a body is here, any time may have passed.
 */
export async function receiveBody(c: Context, limit: BodyLimit): Promise<boolean> {
  const { headers } = c.req.raw;
  const body = await readBody(c.req.raw, limit);
  if (!body) return false;
  c.req.raw = withBody(c.req.raw, body);
  return body.byteLength > 0 || headers.has("content-length") || headers.has("transfer-encoding");
}
