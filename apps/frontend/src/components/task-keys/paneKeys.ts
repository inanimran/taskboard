import { useEffect, useRef } from "react";
import type { TaskMenuKind } from "./TaskMenu";

/** What the task pane does for the shared keys while it is open. */
export type PaneKeys = {
  taskId: string;
  /** The task was deleted meanwhile, so no key may change it. */
  gone: boolean;
  editTitle: () => void;
  openField: (kind: TaskMenuKind) => void;
  remove: () => void;
};

let pane: PaneKeys | null = null;
let titleWanted: string | null = null;

export const currentPane = () => pane;

/** Edits the title of the task in the pane, or as soon as the pane shows that task. */
export function editTitleOf(taskId: string): void {
  if (pane?.taskId === taskId) pane.editTitle();
  else titleWanted = taskId;
}

export function usePaneKeys(keys: PaneKeys): void {
  const latest = useRef(keys);
  latest.current = keys;
  const { taskId, gone } = keys;
  useEffect(() => {
    const own: PaneKeys = {
      taskId,
      gone,
      editTitle: () => latest.current.editTitle(),
      openField: (kind) => latest.current.openField(kind),
      remove: () => latest.current.remove(),
    };
    pane = own;
    const isWanted = titleWanted === taskId;
    titleWanted = null;
    if (isWanted) own.editTitle();
    return () => {
      if (pane === own) pane = null;
    };
  }, [taskId, gone]);
}
