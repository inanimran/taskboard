import type { ChangeEvent, ReminderEvent } from "@taskboard/core";
import type { UserRole } from "@taskboard/platform";
import { log } from "./log";

export type { ReminderEvent };
export type ServerEvent = ChangeEvent | ReminderEvent;

/** Who an SSE stream authenticated as; used to close streams when that credential is revoked. */
export type StreamAuth =
  { kind: "session"; sessionId: string; userId: string } | { kind: "token"; tokenId: string; userId: string };

export type InvalidationEvent = {
  type: "invalidate";
  auth: StreamAuth | { kind: "sessions"; userId: string } | { kind: "user"; userId: string } | "all";
};
export type HubEvent = ServerEvent | InvalidationEvent;

/** Who may receive an event on an SSE stream; absent means everyone signed in. */
export type PublishAudience = {
  roles?: readonly UserRole[];
  userIds?: readonly string[];
  /** True when only browser sessions, never API keys, may receive the event. */
  sessionsOnly?: boolean;
};

export function isInvalidation(event: HubEvent): event is InvalidationEvent {
  return "type" in event && event.type === "invalidate";
}

type Listener = (event: HubEvent) => void;

/** In-process fan-out of core change events, reminder events and stream invalidations. */
export class EventHub {
  private readonly listeners = new Set<Listener>();
  private readonly audiences = new WeakMap<object, PublishAudience>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  publish(event: ServerEvent, audience?: PublishAudience): void {
    if (audience) this.audiences.set(event, audience);
    this.notify(event);
  }

  /** Who may receive this event; undefined when it goes to every signed-in stream. */
  audienceOf(event: ServerEvent): PublishAudience | undefined {
    return this.audiences.get(event);
  }

  /** Closes streams authenticated as the given session or token. */
  invalidate(auth: StreamAuth): void {
    this.notify({ type: "invalidate", auth });
  }

  /** Closes every open browser session stream belonging to one account. */
  invalidateSessions(userId: string): void {
    this.notify({ type: "invalidate", auth: { kind: "sessions", userId } });
  }

  /** Closes every open stream of one account, both sessions and API keys. */
  invalidateUser(userId: string): void {
    this.notify({ type: "invalidate", auth: { kind: "user", userId } });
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
