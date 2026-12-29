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
  auth:
    | StreamAuth
    | { kind: "sessions"; userId: string }
    | { kind: "user"; userId: string }
    | { kind: "member"; workspaceId: string; userId: string }
    | { kind: "workspace"; workspaceId: string }
    | "all";
};
export type HubEvent = ServerEvent | InvalidationEvent;

/**
 * Who may receive an event on an SSE stream. It names workspaces, people or both, so nothing reaches
 * other workspaces by mistake: with only `workspaceIds` it goes to everybody there, `roles` and
 * `userIds` narrow that down. Without `workspaceIds` it reaches the people named on a stream of any
 * workspace.
 */
export type PublishAudience = {
  /** Only streams that show one of these workspaces. */
  workspaceIds?: readonly string[];
  /** People with one of these roles in the workspace their stream shows. */
  roles?: readonly UserRole[];
  /** People with one of these roles on the server, whatever workspace they look at. */
  serverRoles?: readonly UserRole[];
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
  private readonly audiences = new WeakMap<ServerEvent, readonly PublishAudience[]>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Sends an event once to every stream that is in at least one of the audiences. */
  publish(event: ServerEvent, audience: PublishAudience, ...more: PublishAudience[]): void {
    this.audiences.set(event, [audience, ...more]);
    this.notify(event);
  }

  /** Who may receive this event. */
  audiencesOf(event: ServerEvent): readonly PublishAudience[] {
    return this.audiences.get(event) ?? [];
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

  /** Closes one account's streams of one workspace, because it is no longer in it. */
  invalidateMember(workspaceId: string, userId: string): void {
    this.notify({ type: "invalidate", auth: { kind: "member", workspaceId, userId } });
  }

  /** Closes every stream of one workspace, because it is archived. */
  invalidateWorkspace(workspaceId: string): void {
    this.notify({ type: "invalidate", auth: { kind: "workspace", workspaceId } });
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
