import type { SubscribeStatus, TaskboardEvent } from "@taskboard/client";
import { isApiError } from "./client";
import type { Me } from "./me";

const RESTART_MS = 1000;
const RESTART_MAX_MS = 30_000;

export type EventStreamOptions = {
  subscribe: (
    listener: (event: TaskboardEvent) => void,
    options: { onStatus: (status: SubscribeStatus) => void },
  ) => () => void;
  /** Asks the server who is signed in. While somebody signs out here it waits. */
  me: () => Promise<Me>;
  onEvent: (event: TaskboardEvent) => void;
  onStatus: (status: SubscribeStatus) => void;
  /** The server refused the stream, yet somebody is signed in: maybe a different person by now. */
  onSession: (me: Me) => void;
  onSignedOut: () => void;
  /** The person is no longer in the workspace, or it is archived; then the stream is over. */
  isLost: () => boolean;
};

/**
 * Keeps the event stream going. The server closes it for good when a session ends, but by the time that
 * is looked into another tab may have signed in again; then it starts over, waiting longer each time it
 * is refused. Returns how to stop.
 */
export function startEventStream(options: EventStreamOptions): () => void {
  let disposed = false;
  let refused = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe = () => {};

  const onClosed = async () => {
    try {
      const me = await options.me();
      if (disposed) return;
      if (!me.user && !me.token) return options.onSignedOut();
      options.onSession(me);
    } catch (error) {
      if (disposed) return;
      if (isApiError(error) && error.status === 401) return options.onSignedOut();
    }
    // Showing another account may have ended this stream.
    if (disposed || options.isLost()) return;
    timer = setTimeout(connect, Math.min(RESTART_MAX_MS, RESTART_MS * 2 ** refused));
    refused += 1;
  };

  const connect = () => {
    unsubscribe();
    unsubscribe = options.subscribe(options.onEvent, {
      onStatus: (status) => {
        options.onStatus(status);
        if (status === "closed") void onClosed();
        if (status !== "open") return;
        // Changes made since the refusal were missed.
        if (refused > 0) options.onEvent({ type: "resync" });
        refused = 0;
      },
    });
  };

  connect();
  return () => {
    disposed = true;
    clearTimeout(timer);
    unsubscribe();
  };
}
