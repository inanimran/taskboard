import { droppedFiles, hasFiles } from "../../../lib/files";
import type { UploadPlace } from "../../../lib/uploadQueue";

export type DropHandlers = {
  /** Where the files over the pane would go; null when they are gone. */
  onOver: (place: UploadPlace | null) => void;
  onDrop: (place: UploadPlace, files: File[], point: { x: number; y: number }) => void;
  onFolders: (names: string[]) => void;
};

const placeAt = (event: Event): UploadPlace => {
  const box = (event.target as Element | null)?.closest?.<HTMLElement>("[data-drop]");
  return (box?.dataset.drop as UploadPlace | undefined) ?? "task";
};

/**
 * Takes the files dropped on a pane, for the text under the pointer or for the task. It hears of them before
 * the editor and the page, which would both do something of their own. Dragged text is left to them.
 */
export function takeDrops(pane: HTMLElement, { onOver, onDrop, onFolders }: DropHandlers): () => void {
  let timer: number | undefined;
  const take = (event: DragEvent): DataTransfer | null => {
    if (!event.dataTransfer || !hasFiles(event.dataTransfer)) return null;
    event.preventDefault();
    event.stopPropagation();
    window.clearTimeout(timer);
    return event.dataTransfer;
  };
  const over = (event: DragEvent) => {
    const data = take(event);
    if (!data) return;
    data.dropEffect = "copy";
    onOver(placeAt(event));
    // Leaving the window or pressing Escape does not always say so; a drag repeats this all the time.
    timer = window.setTimeout(() => onOver(null), 300);
  };
  const drop = (event: DragEvent) => {
    const data = take(event);
    if (!data) return;
    onOver(null);
    const { files, folders } = droppedFiles(data);
    if (folders.length > 0) onFolders(folders);
    if (files.length > 0) onDrop(placeAt(event), files, { x: event.clientX, y: event.clientY });
  };
  pane.addEventListener("dragenter", over, true);
  pane.addEventListener("dragover", over, true);
  pane.addEventListener("drop", drop, true);
  return () => {
    window.clearTimeout(timer);
    onOver(null);
    pane.removeEventListener("dragenter", over, true);
    pane.removeEventListener("dragover", over, true);
    pane.removeEventListener("drop", drop, true);
  };
}
