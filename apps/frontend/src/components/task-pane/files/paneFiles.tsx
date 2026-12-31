import type { Task, TaskFile } from "@taskboard/client";
import { Upload as UploadIcon } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useBoard, useLatestComments, useMe } from "../../../api/hooks";
import { filesToPaste, hasFiles } from "../../../lib/files";
import type { Anchor } from "../../../lib/linkPlace";
import type { Upload, UploadPlace } from "../../../lib/uploadQueue";
import { useScope } from "../../../lib/workspace";
import { useToast } from "../../../ui";
import { useTaskGone } from "../taskGone";
import { takeDrops } from "./dropFiles";
import { TextFilesContext } from "./InlineFile";
import { uploads, useTaskUploads } from "./uploads";

type Point = { x: number; y: number };

type PaneFiles = {
  /** Whether files can be added here. Otherwise nothing about adding them is shown. */
  canAttach: boolean;
  scope: string;
  taskId: string;
  /** Opens the file chooser of the device. */
  pick: (place: UploadPlace) => void;
  add: (place: UploadPlace, files: readonly File[], point?: Point) => void;
  /** The description says where in it a file belongs: at a point on screen, or at the cursor. */
  setNotesAnchor: (read: ((point?: Point) => Anchor) | null) => void;
};

const PaneFilesContext = createContext<PaneFiles>({
  canAttach: false,
  scope: "",
  taskId: "",
  pick: () => {},
  add: () => {},
  setNotesAnchor: () => {},
});
const DropTargetContext = createContext<UploadPlace | null>(null);

export const usePaneFiles = () => useContext(PaneFilesContext);

/** Where a file that is dragged over the pane would go. Apart, because only what lights up follows it. */
export const useDropTarget = () => useContext(DropTargetContext);

export const useMaxFileBytes = (): number | null => useMe().data?.files?.maxBytes ?? null;

/** The uploads for one place of the task on screen, or for all of them. */
export function useUploadsAt(place?: UploadPlace): readonly Upload[] {
  const { scope, taskId } = usePaneFiles();
  return useTaskUploads(scope, taskId, place);
}

/** Takes the files of a paste into a text field, unless there is text to paste. */
export function usePasteFiles(place: UploadPlace) {
  const { canAttach, add } = usePaneFiles();
  return (event: { clipboardData: DataTransfer; preventDefault: () => void }) => {
    const files = canAttach ? filesToPaste(event.clipboardData) : [];
    if (files.length === 0) return;
    event.preventDefault();
    add(place, files);
  };
}

/** Everything about files in the pane of one task: choosing, dropping, and which files its texts name. */
export function PaneFilesProvider({
  task,
  pane,
  children,
}: {
  task: Task;
  /** The element that files can be dropped on. */
  pane: HTMLElement | null;
  children: ReactNode;
}) {
  const { key: scope } = useScope();
  const { data: me } = useMe();
  const { data: board } = useBoard(task.boardId);
  const gone = useTaskGone();
  const { toast } = useToast();
  const maxBytes = useMaxFileBytes();
  const canAttach = Boolean(me?.files?.enabled) && !gone && board !== undefined && !board.archivedAt;
  const pickerRef = useRef<HTMLInputElement>(null);
  const placeRef = useRef<UploadPlace>("task");
  const notesAnchorRef = useRef<((point?: Point) => Anchor) | null>(null);
  const [target, setTarget] = useState<UploadPlace | null>(null);

  const { id: taskId, identifier } = task;
  const notesRef = useRef(task.notes ?? "");
  notesRef.current = task.notes ?? "";
  const add = useCallback(
    (place: UploadPlace, files: readonly File[], point?: Point) => {
      if (files.length === 0) return;
      const end = notesRef.current.replace(/\r\n?/g, "\n");
      const anchor =
        place === "notes"
          ? (notesAnchorRef.current?.(point) ?? { at: end.length, before: end.slice(-40), after: "" })
          : undefined;
      uploads.add(
        files.map((file) => ({
          scope,
          taskId,
          task: identifier,
          place,
          file,
          ...(anchor ? { anchor } : {}),
        })),
        maxBytes,
      );
    },
    [scope, taskId, identifier, maxBytes],
  );
  const pick = useCallback((place: UploadPlace) => {
    placeRef.current = place;
    pickerRef.current?.click();
  }, []);
  const setNotesAnchor = useCallback((read: ((point?: Point) => Anchor) | null) => {
    notesAnchorRef.current = read;
  }, []);

  useEffect(() => {
    if (!pane || !canAttach) return;
    return takeDrops(pane, {
      onOver: setTarget,
      onDrop: add,
      onFolders: (names) =>
        toast({
          title: names.length === 1 ? `${names[0]} is a folder` : "Folders can't be attached",
          description: "Open it and drop the files that are in it.",
          variant: "danger",
        }),
    });
  }, [pane, canAttach, add, toast]);

  const { comments } = useLatestComments(taskId);
  const { attachments, files } = task;
  const text = useMemo(() => {
    const all = [
      ...(files ?? []),
      ...(attachments ?? []).map(({ file }) => file),
      ...(comments ?? []).flatMap((comment) => comment.files ?? []),
    ];
    const byId = new Map<string, TaskFile>();
    for (const file of all) if (!byId.has(file.id)) byId.set(file.id, file);
    const known = [...byId.values()];
    return { files: known, images: known.filter(({ hasPreview }) => hasPreview) };
  }, [files, attachments, comments]);

  const value = useMemo<PaneFiles>(
    () => ({ canAttach, scope, taskId, pick, add, setNotesAnchor }),
    [canAttach, scope, taskId, pick, add, setNotesAnchor],
  );

  return (
    <PaneFilesContext value={value}>
      <TextFilesContext value={text}>
        <DropTargetContext value={target}>{children}</DropTargetContext>
        {canAttach && (
          <input
            ref={pickerRef}
            type="file"
            multiple
            hidden
            aria-hidden="true"
            tabIndex={-1}
            data-file-picker=""
            onChange={({ currentTarget }) => {
              add(placeRef.current, [...(currentTarget.files ?? [])]);
              currentTarget.value = "";
            }}
          />
        )}
        <UploadSpeech />
        {target === "task" && <DropOverlay task={identifier} />}
      </TextFilesContext>
    </PaneFilesContext>
  );
}

/** Says for screen readers when files of the task start and arrive; the others see it. */
function UploadSpeech() {
  const list = useUploadsAt();
  const { scope, taskId } = usePaneFiles();
  const [said, setSaid] = useState("");
  const known = useRef(list);
  useEffect(() => {
    const started = list.filter(({ id }) => !known.current.some((upload) => upload.id === id));
    known.current = list;
    if (started.length > 0) setSaid(`Uploading ${started.map(({ name }) => name).join(", ")}`);
  }, [list]);
  useEffect(
    () =>
      uploads.onFinished((upload) => {
        if (upload.scope === scope && upload.taskId === taskId) setSaid(`${upload.name} uploaded`);
      }),
    [scope, taskId],
  );
  return (
    <span role="status" className="sr-only">
      {said}
    </span>
  );
}

function DropOverlay({ task }: { task: string }) {
  return (
    <div
      role="status"
      className="tb-fade-in tb-drop-overlay pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-2 rounded-[var(--radius-lg)] border-2 border-dashed border-accent p-6 text-center"
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-full bg-accent-soft text-accent">
        <UploadIcon className="h-5 w-5" aria-hidden="true" />
      </span>
      <span className="text-base font-semibold text-ink">Drop to attach to {task}</span>
      <span className="text-xs text-ink-secondary">Drop on Description or Comment to insert inline</span>
    </div>
  );
}

/** A file dropped beside every place for it would replace the page, with all that is typed in it. */
export function useDropGuard(): void {
  useEffect(() => {
    const guard = (event: DragEvent) => {
      if (event.defaultPrevented || !hasFiles(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);
}
