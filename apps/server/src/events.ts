import type { ChangeEvent, ReminderEvent } from "@taskboard/core";
import { log } from "./log";

export type { ReminderEvent };
export type ServerEvent = ChangeEvent | ReminderEvent;

/** Who an SSE stream authenticated as; used to close streams when that credential is revoked. */
export type StreamAuth =
  { kind: "session"; sessionId: string; userId: string } | { kind: "token"; tokenId: string };

export type InvalidationEvent = {
  type: "invalidate";
  auth: StreamAuth | { kind: "sessions"; userId: string } | "all";
};
export type HubEvent = ServerEvent | InvalidationEvent;

export function isInvalidation(event: HubEvent): event is InvalidationEvent {
  return "type" in event && event.type === "invalidate";
}

type Listener = (event: HubEvent) => void;

/** In-process fan-out of core change events, reminder events and stream invalidations. */
export class EventHub {
  private readonly listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(event: ServerEvent): void {
    this.notify(event);
  }

  /** Closes streams authenticated as the given session or token. */
  invalidate(auth: StreamAuth): void {
    this.notify({ type: "invalidate", auth });
  }

  /** Closes every open browser session stream belonging to one account. */
  invalidateSessions(userId: string): void {
    this.notify({ type: "invalidate", auth: { kind: "sessions", userId } });
  }

  /** Closes every open stream (used on shutdown). */
  closeAll(): void {
    this.notify({ type: "invalidate", auth: "all" });
  }

  private notify(event: HubEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch (err) {
        log.error({ component: "events", err }, "listener failed");
      }
    }
  }

  /** Number of connected subscribers; used by tests and diagnostics. */
  get size(): number {
    return this.listeners.size;
  }
}
