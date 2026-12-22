import type { TaskMenuKind } from "./TaskMenu";

type Opener = (kind: TaskMenuKind, taskId: string) => void;
let opener: Opener | null = null;

export function setMenuOpener(next: Opener | null): void {
  opener = next;
}

/** Opens a task's menu at its row, as its key does. */
export const openTaskMenu: Opener = (kind, taskId) => opener?.(kind, taskId);
