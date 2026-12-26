import { useHotkey } from "../lib/hotkeys";
import { useToast } from "../ui";

/** Ctrl+Z runs the newest undo. Text fields and open dialogs keep their own. */
export function UndoHotkey() {
  const { undoNewest } = useToast();
  useHotkey(
    "mod+z",
    (event) => {
      if (event.repeat || event.shiftKey) return;
      undoNewest();
    },
    {
      description: "Undo the last action",
      group: "Global",
    },
  );
  return null;
}
