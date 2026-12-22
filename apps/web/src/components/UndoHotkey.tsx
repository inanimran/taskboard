import { useHotkey } from "../lib/hotkeys";
import { useToast } from "../ui";

/** Ctrl+Z presses Undo on the toast that is up. Text fields and open dialogs keep their own. */
export function UndoHotkey() {
  const { undoNewest } = useToast();
  useHotkey("mod+z", (event) => void (!event.shiftKey && undoNewest()), {
    description: "Undo the last action",
    group: "Global",
  });
  return null;
}
