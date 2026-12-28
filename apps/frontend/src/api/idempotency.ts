import { isApiError } from "./client";
import { randomId } from "./ownEvents";

export const IDEMPOTENCY_GONE_MESSAGE =
  "This was saved before and has been deleted since. Send it again to add it anew.";

export type IdempotencyDecision = "retry" | "gone" | "fail";

export type IdempotentAttempt = { action: string; key: string };

/**
 * The key for an attempted action: the same while it is the same action, and a new one for another
 * action or after the previous attempt succeeded and was cleared.
 */
export function actionIdempotencyKey(
  previous: IdempotentAttempt | null,
  action: string,
  makeKey: () => string = randomId,
): IdempotentAttempt {
  return previous?.action === action ? previous : { action, key: makeKey() };
}

/** What a failed create calls for: one new-key retry on conflict, a new key after gone, else fail. */
export function idempotencyDecision(error: unknown, retried: boolean): IdempotencyDecision {
  if (!isApiError(error) || error.status !== 409) return "fail";
  if (error.code === "idempotency_conflict") return retried ? "fail" : "retry";
  if (error.code === "idempotency_gone") return "gone";
  return "fail";
}

export type IdempotentResult<T> = { ok: true; value: T } | { ok: false; error: unknown; gone: boolean };

/**
 * Sends once with `key`. A conflict makes a new key and sends once more by itself; a gone key is
 * replaced so the next Retry or Send works.
 */
export async function sendIdempotent<T>(
  key: string,
  onChangeKey: (next: string) => void | Promise<void>,
  send: (key: string) => Promise<T>,
): Promise<IdempotentResult<T>> {
  let current = key;
  let retried = false;
  for (;;) {
    try {
      return { ok: true, value: await send(current) };
    } catch (error) {
      const decision = idempotencyDecision(error, retried);
      if (decision === "fail") return { ok: false, error, gone: false };
      current = randomId();
      await onChangeKey(current);
      if (decision === "gone") return { ok: false, error, gone: true };
      retried = true;
    }
  }
}
