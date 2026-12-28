const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_WINDOW_MS = 15 * 60 * 1000;

export type LoginThrottleOptions = { maxAttempts?: number; windowMs?: number };
export type LoginThrottleStatus = { allowed: boolean; retryAfterMs: number };

/**
 * In-memory failed-login throttle keyed by caller-chosen key (e.g. IP + username). At most
 * `maxAttempts` failures are kept in a rolling `windowMs`; a success resets the key.
 */
export class LoginThrottle {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly failures = new Map<string, number[]>();

  constructor({
    maxAttempts = DEFAULT_MAX_ATTEMPTS,
    windowMs = DEFAULT_WINDOW_MS,
  }: LoginThrottleOptions = {}) {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
      throw new RangeError("maxAttempts must be a positive integer");
    }
    if (!Number.isFinite(windowMs) || windowMs < 1) {
      throw new RangeError("windowMs must be a positive number");
    }
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  /** Whether an attempt for `key` may proceed, and how long to wait when it may not. */
  check(key: string, now: Date): LoginThrottleStatus {
    const nowMs = now.getTime();
    const failures = this.prune(key, nowMs);
    if (failures.length < this.maxAttempts) return { allowed: true, retryAfterMs: 0 };

    // Enough oldest failures must expire to leave room below the limit.
    const blocking = failures[failures.length - this.maxAttempts] ?? nowMs;
    return {
      allowed: false,
      retryAfterMs: Math.max(0, blocking + this.windowMs - nowMs),
    };
  }

  /**
   * Checks and, when allowed, records an attempt immediately. Callers should use this before an
   * async credential check so parallel guesses cannot all pass the limit before failures are stored;
   * clear the key with `succeed` on success.
   */
  reserve(key: string, now: Date): LoginThrottleStatus {
    const status = this.check(key, now);
    if (status.allowed) this.fail(key, now);
    return status;
  }

  /** Records a failed attempt for `key`, sweeping keys whose failures have all expired. */
  fail(key: string, now: Date): void {
    const nowMs = now.getTime();
    const cutoff = nowMs - this.windowMs;
    for (const [other, stamps] of this.failures) {
      const kept = stamps.filter((at) => at > cutoff);
      if (kept.length === 0) this.failures.delete(other);
      else this.failures.set(other, kept);
    }
    const failures = this.prune(key, nowMs);
    failures.push(nowMs);
    this.failures.set(key, failures);
  }

  /** Gives back one attempt reserved at `at`, leaving earlier failures in place. */
  release(key: string, at: Date): void {
    const stamps = this.failures.get(key);
    if (!stamps) return;
    const index = stamps.lastIndexOf(at.getTime());
    if (index === -1) return;
    stamps.splice(index, 1);
    if (stamps.length === 0) this.failures.delete(key);
    else this.failures.set(key, stamps);
  }

  /** Clears all recorded failures for `key` after a successful login. */
  succeed(key: string): void {
    this.failures.delete(key);
  }

  private prune(key: string, nowMs: number): number[] {
    const cutoff = nowMs - this.windowMs;
    const kept = (this.failures.get(key) ?? []).filter((at) => at > cutoff);
    if (kept.length === 0) this.failures.delete(key);
    else this.failures.set(key, kept);
    return kept;
  }
}
