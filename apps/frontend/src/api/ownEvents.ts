import type { TaskboardEvent } from "@taskboard/client";

/**
 * Identifies this tab to the server, which tags the events its requests cause. Plain random bytes:
 * `crypto.randomUUID` doesn't exist when the app is opened over http on the local network.
 */
export const clientId = randomId();

export function randomId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
}

const REORDER_ECHO_MS = 10_000;
const expectedReorders = new Map<string, number>();

/** Announces a reorder whose resulting positions this tab writes itself. */
export function expectReorder(taskIds: string[]): void {
  const until = Date.now() + REORDER_ECHO_MS;
  for (const id of taskIds) expectedReorders.set(id, until);
}

/**
 * Whether an event only repeats a change this tab made and has already written to its caches. Every
 * mutation hook updates or invalidates what it touches, with one exception: placing a card between
 * two others can make the server renumber the rest of the column, which no response mentions.
 */
export function isOwnEcho(event: TaskboardEvent, ownId = clientId): boolean {
  if (event.origin !== ownId || "type" in event) return false;
  if (event.entity !== "task" || event.action !== "reordered") return true;
  const until = expectedReorders.get(event.id);
  expectedReorders.delete(event.id);
  return until !== undefined && until > Date.now();
}
