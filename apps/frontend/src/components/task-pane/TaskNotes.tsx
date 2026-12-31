import type { Task } from "@taskboard/client";
import { Paperclip } from "lucide-react";
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useActivity, useSettings } from "../../api/hooks";
import { backgroundModule, useBackgroundModule } from "../../lib/backgroundModule";
import { cn } from "../../lib/cn";
import { useOpenTask } from "../../lib/useOpenTask";
import { useScope } from "../../lib/workspace";
import { Button, Skeleton, useToast } from "../../ui";
import { ConflictNotice, SaveError } from "./DraftNotices";
import { usePaneFiles, useUploadsAt } from "./files/paneFiles";
import { HISTORY_PAGE } from "./HistorySection";
import { MarkdownView } from "./MarkdownView";
import type { EditStart } from "./notes-editor/NotesEditor";
import { markNotesSeen, notesSeenAt } from "./notesSeen";
import { agentNoteLines, type NoteMarks } from "./notesText";
import { SaveStatus } from "./SaveStatus";
import { useTaskText } from "./saving";
import { useTaskGone } from "./taskGone";

const notesEditor = backgroundModule(() => import("./notes-editor/NotesEditor"));

/** Loads the editor of the notes, which is its own file. Until then they are only rendered. */
export const preloadNotesEditor = notesEditor.preload;

/**
 * The empty state, the rendered notes and the editor share one box, so the text stays in its place. It
 * reaches 12px out, so the text keeps the pane's edge. Its line is a ring, which takes no room.
 */
const BOX =
  "tb-notes-box -mx-3 block w-[calc(100%+24px)] rounded-[var(--radius-md)] px-3 py-2 text-base leading-[22px] ring-1 ring-inset transition-[background-color,box-shadow] duration-100 pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-input)] pointer-coarse:leading-6";
const BOX_AT_REST = "ring-transparent hover:bg-surface-hover/50 dark:hover:bg-surface-hover/25";
const BOX_EDITING = "ring-accent/60";

export interface TaskNotesProps {
  task: Task & { hasNotes?: boolean };
  isPlaceholderData?: boolean;
}

export function TaskNotes({ task, isPlaceholderData = false }: TaskNotesProps) {
  // Never mount the editor or autosave hook while task data is a card placeholder (cards omit notes).
  if (isPlaceholderData) return task.hasNotes === false ? <EmptyNotes /> : <NotesSkeleton />;
  return <NotesField task={task} />;
}

const ACTIONS_ID = "task-notes-actions";

/** The heading of the description, with room at its end for what only shows while it is edited. */
export function NotesHeading() {
  return (
    <div className="mb-1 flex h-6 items-center justify-between gap-2 pointer-coarse:h-auto pointer-coarse:min-h-7">
      <h3 className="text-base font-semibold text-ink pointer-coarse:text-[length:var(--tb-text-heading)]">
        Description
      </h3>
      <span id={ACTIONS_ID} className="contents" />
    </div>
  );
}

/** Reached with Shift+Tab from the text, which stays open while the focus is on it. */
function AttachToNotes({ onLeave }: { onLeave: (byKey: boolean) => void }) {
  const { canAttach, pick } = usePaneFiles();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById(ACTIONS_ID)), []);
  if (!slot || !canAttach) return null;
  return createPortal(
    <Button
      size="sm"
      variant="ghost"
      aria-label="Insert file into description"
      title="Insert file into description"
      // The cursor stays in the text, which is where the file goes.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => pick("notes")}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onLeave(true);
      }}
      onBlur={({ currentTarget, relatedTarget }) => {
        const isInText = relatedTarget?.closest("[data-notes-box]");
        // Choosing a file, or switching to another window, leaves the focus where it is.
        if (!isInText && document.activeElement !== currentTarget) onLeave(false);
      }}
      data-notes-attach=""
      className="tb-hit-40 -mr-2 pointer-coarse:h-7! pointer-coarse:before:h-[var(--tb-control-h)]!"
    >
      <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
      Attach
    </Button>,
    slot,
  );
}

function NotesSkeleton() {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 300);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <section
      aria-label="Description"
      aria-busy="true"
      className={cn("space-y-2 py-1", visible ? "tb-fade-in" : "opacity-0")}
    >
      <Skeleton className="h-3.5 w-3/4" />
      <Skeleton className="h-3.5 w-1/2" />
      <Skeleton className="h-3.5 w-2/3" />
    </section>
  );
}

function EmptyNotes({ onEdit }: { onEdit?: () => void }) {
  return (
    <section aria-label="Description" aria-busy={onEdit ? undefined : "true"}>
      <button
        type="button"
        onClick={onEdit}
        className={cn(BOX, BOX_AT_REST, "cursor-text text-left text-ink-muted")}
      >
        Add a description
      </button>
    </section>
  );
}

/** The lines agents added since this task was last open here. They stay marked until it is closed. */
function useNewNoteLines(taskId: string): NoteMarks | undefined {
  const { key: scope } = useScope();
  const [lastVisit] = useState(() => notesSeenAt(scope, taskId));
  const { data: settings } = useSettings();
  const { data: entries } = useActivity({ taskId, limit: HISTORY_PAGE, offset: 0 });
  const latest = entries?.[0]?.at;
  useEffect(() => {
    if (latest) markNotesSeen(scope, taskId, latest);
  }, [scope, taskId, latest]);
  // On a first visit, whatever the owner hasn't marked as seen yet is new.
  const since = lastVisit ?? settings?.personal.agentSeenAt;
  return useMemo(() => (entries && since ? agentNoteLines(entries, since) : undefined), [entries, since]);
}

function NotesField({ task }: { task: Task }) {
  const viewRef = useRef<HTMLDivElement | null>(null);
  const undoableRef = useRef(false);
  const notes = useTaskText({ task, field: "notes", pauseMs: 1500 });
  const newLines = useNewNoteLines(task.id);
  const editor = useBackgroundModule(notesEditor);
  const waiting = useUploadsAt("notes");
  const [editing, setEditing] = useState<EditStart | null>(null);
  const isEditing = editing !== null;
  const gone = useTaskGone();
  const { openTask } = useOpenTask();
  const { toast } = useToast();

  const edit = (start: EditStart) => {
    setEditing(start);
    if (editor.state !== "failed") return;
    void preloadNotesEditor().then((isLoaded) => {
      if (isLoaded) return;
      setEditing(null);
      toast({
        title: "Could not load the description editor",
        description: "Check the connection, or reload the page.",
        variant: "danger",
      });
    });
  };

  const leave = (byKey: boolean) => {
    notes.onBlur();
    setEditing(null);
    if (byKey) viewRef.current?.focus({ preventScroll: true });
  };

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    if (
      isEditing ||
      (event.target as Element).closest("a, img, [role=checkbox], [data-mention-link], [data-file]")
    )
      return;
    // Selecting text to copy it is not a wish to edit it.
    if (!window.getSelection()?.isCollapsed) return;
    edit({ x: event.clientX, y: event.clientY });
  };

  const isEmpty = !notes.text.trim() && !notes.error && notes.theirs === null && waiting.length === 0;
  if (!isEditing && isEmpty) return <EmptyNotes onEdit={() => edit("end")} />;

  // Text an earlier visit could not save, with nothing under way that will.
  const isLeftBehind = !gone && !isEditing && notes.unsaved && !notes.saving && notes.theirs === null;

  return (
    <section aria-label="Description" data-draft-key={`${task.id}:notes`} className="space-y-2">
      <SaveStatus field={notes} />
      {isEditing && <AttachToNotes onLeave={leave} />}

      {/* biome-ignore lint/a11y/useSemanticElements: a button can't hold the links and lists of the notes */}
      <div
        ref={viewRef}
        data-notes-box=""
        role="group"
        tabIndex={isEditing ? -1 : 0}
        aria-label={isEditing ? "Description" : "Description. Press Enter to edit."}
        onClick={handleClick}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.target !== e.currentTarget || isEditing) return;
          e.preventDefault();
          edit("end");
        }}
        className={cn(
          BOX,
          isEditing ? BOX_EDITING : BOX_AT_REST,
          "min-h-9.5 cursor-text text-ink focus-visible:outline-offset-0",
        )}
      >
        {editor.state === "ready" ? (
          <editor.module.default
            text={notes.text}
            editing={editing}
            newLines={newLines}
            mentions={task.mentions}
            taskId={task.id}
            boardId={task.boardId}
            onOpenTask={openTask}
            undoableRef={undoableRef}
            onChange={notes.onChange}
            onCommit={() => void notes.commit()}
            onLeave={leave}
            onEdit={edit}
          />
        ) : (
          <MarkdownView
            value={notes.text}
            mentions={task.mentions}
            files={task.files}
            sourceTaskId={task.id}
            className="tb-notes"
          />
        )}
      </div>

      {notes.theirs !== null && (
        <ConflictNotice
          label="description"
          theirs={notes.theirs}
          onKeepMine={notes.keepMine}
          onTakeTheirs={() => {
            undoableRef.current = true;
            notes.takeTheirs();
          }}
        />
      )}

      {(notes.error || isLeftBehind) && (
        <SaveError
          message={notes.error ?? "changes from an earlier visit are only on this device."}
          onRetry={() => void notes.commit()}
        />
      )}
    </section>
  );
}
