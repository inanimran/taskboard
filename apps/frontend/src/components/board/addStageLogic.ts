import { actionIdempotencyKey, type IdempotentAttempt } from "../../api/idempotency";

export type StageNameRestore = { next: string; restored: boolean };

/** Puts a failed stage name back only while the field is still empty. */
export function restoreStageName(current: string, failed: string): StageNameRestore {
  return current === "" ? { next: failed, restored: true } : { next: current, restored: false };
}

export function stageFailureTitle(failed: string, restored: boolean): string {
  return restored ? "Could not add the stage" : `Could not add the stage "${failed}"`;
}

/** Whether a failed stage may go back into the field the user is looking at right now. */
export function shouldRestoreStageName(
  mounted: boolean,
  pressedBoardId: string,
  currentBoardId: string,
  currentName: string,
): boolean {
  return mounted && pressedBoardId === currentBoardId && currentName === "";
}

/** The retry keys for one board's stage names, separate from every other board's. */
export function stageKeysForBoard(
  attempts: Map<string, Map<string, string>>,
  boardId: string,
): Map<string, string> {
  let keys = attempts.get(boardId);
  if (!keys) {
    keys = new Map();
    attempts.set(boardId, keys);
  }
  return keys;
}

/** The retry key for this stage name, reusing the one kept for the same name. */
export function claimStageAttempt(
  keys: Map<string, string>,
  name: string,
  makeKey?: () => string,
): IdempotentAttempt {
  const previous = keys.get(name);
  const attempt = actionIdempotencyKey(
    previous === undefined ? null : { action: name, key: previous },
    name,
    makeKey,
  );
  keys.set(name, attempt.key);
  return attempt;
}

/** Replaces one stage attempt's key without touching a newer attempt for the same name. */
export function replaceStageAttempt(
  keys: Map<string, string>,
  name: string,
  previousKey: string,
  nextKey: string,
): void {
  if (keys.get(name) === previousKey) keys.set(name, nextKey);
}

/** Removes one stage attempt's key after success, leaving other attempts alone. */
export function releaseStageAttempt(keys: Map<string, string>, name: string, key: string): void {
  if (keys.get(name) === key) keys.delete(name);
}
