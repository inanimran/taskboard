/**
 * Which tasks were just changed, and how. Lists read it to tell a change worth showing from data that was
 * merely fetched again: only a task noted here closes, opens or gets a tint.
 *
 * - `complete`: stays a moment with its check before it leaves.
 * - `move`: anything else done here: a new date or stage, reopened, deleted, restored.
 * - `agent`: changed by an agent or on another device.
 * - `drop`: dragged. The drag already showed the way, so it only gets the tint.
 */
export type MotionKind = "complete" | "move" | "agent" | "drop";
export type MotionNote = { kind: MotionKind; seq: number; at: number };

/** Longer than a change made elsewhere needs to be announced and fetched. */
const FRESH_MS = 5000;

/** The check fills in 140ms and then stays for 400ms. */
export const HOLD_MS = 540;
export const CLOSE_MS = 180;
export const TINT_MS = 600;

const notes = new Map<string, MotionNote>();
let seq = 0;
let holdUntil = 0;

export function noteMotion(ids: string | Iterable<string>, kind: MotionKind): void {
  const at = Date.now();
  for (const [id, note] of notes) if (at - note.at > FRESH_MS) notes.delete(id);
  seq += 1;
  for (const id of typeof ids === "string" ? [ids] : ids) notes.set(id, { kind, seq, at });
}

/** The latest change to a task, unless it is old or not newer than `after`. */
export function motionOf(id: string, after = 0): MotionNote | undefined {
  const note = notes.get(id);
  return note && note.seq > after && Date.now() - note.at <= FRESH_MS ? note : undefined;
}

export const latestMotion = () => seq;

/** Finished tasks everywhere wait together until this moment, so none closes under the next click. */
export const heldUntil = () => holdUntil;
export function extendHold(now = Date.now()): void {
  holdUntil = Math.max(holdUntil, now + HOLD_MS);
}
