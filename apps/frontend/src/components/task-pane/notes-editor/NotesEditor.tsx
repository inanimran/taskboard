import { history, historyKeymap, isolateHistory, standardKeymap } from "@codemirror/commands";
import { defineLanguageFacet, Language } from "@codemirror/language";
import { EditorState, StateEffect, StateField, Transaction } from "@codemirror/state";
import { type Command, EditorView, keymap, placeholder } from "@codemirror/view";
import { GFM, parser } from "@lezer/markdown";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { BoardStage, Task, TaskMentionRef } from "@taskboard/client";
import { findMentions } from "@taskboard/core/browser";
import {
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { stagesQuery } from "../../../api/queries";
import { filesToPaste } from "../../../lib/files";
import { anchorAt, findAnchor } from "../../../lib/linkPlace";
import {
  getPickedMentions,
  lookupCachedMentionRef,
  rememberMention,
  subscribePickedMentions,
  taskToMentionRef,
} from "../../../lib/mentionStore";
import {
  detectMentionTrigger,
  type MentionTrigger,
  resolveMentionRef,
  shouldCloseOnSpace,
} from "../../../lib/mentions";
import { useScope } from "../../../lib/workspace";
import { MentionMenu, useMentionCandidates } from "../../mentions/MentionMenu";
import type { CaretAnchorRect } from "../../mentions/textareaCaret";
import { changedPart } from "../draftState";
import { InlineFile } from "../files/InlineFile";
import { usePaneFiles, useUploadsAt } from "../files/paneFiles";
import { UploadRow } from "../files/UploadRow";
import { registerNotes, uploads } from "../files/uploads";
import { mapMarkedLines, type NoteMarks } from "../notesText";
import { livePreview } from "./livePreview";
import { noteKeymap } from "./noteCommands";
import { changeUploads, placeUpload, SlotHost, slotHost, uploadMarks } from "./noteFiles";
import { applyToSource, toDocument } from "./noteSource";
import {
  holdRaw,
  isEditing,
  type ResolvedNoteMention,
  setEditing,
  setNewLines,
  setNoteMentions,
} from "./noteState";
import { noteTheme } from "./noteTheme";
import { codePosition, tablePosition } from "./noteWidgets";

/** Draws what the editor made room for. */
function Slots({ host, onDrawn }: { host: SlotHost; onDrawn: () => void }) {
  const slots = useSyncExternalStore(host.subscribe, host.all);
  const list = useUploadsAt("notes");
  // Its size is only known now. Pictures say theirs beforehand, so nothing moves when they arrive.
  // biome-ignore lint/correctness/useExhaustiveDependencies: whenever something else is drawn
  useLayoutEffect(onDrawn, [slots, list]);
  return slots.map(({ key, element, file }) => {
    if (file.kind === "file") return createPortal(<InlineFile {...file} />, element, key);
    const upload = list.find(({ id }) => id === file.id);
    return upload && createPortal(<UploadRow upload={upload} />, element, key);
  });
}

const setMentionAria = StateEffect.define<Record<string, string>>();
const mentionAria = StateField.define<Record<string, string>>({
  create: () => ({}),
  update: (value, tr) => {
    for (const effect of tr.effects) {
      if (effect.is(setMentionAria)) return effect.value;
    }
    return value;
  },
  provide: (field) => EditorView.contentAttributes.from(field),
});

let notePickedVersion = 0;
const subscribeNotePicked = (listener: () => void) =>
  subscribePickedMentions(() => {
    notePickedVersion += 1;
    listener();
  });
const getNotePickedSnapshot = () => notePickedVersion;

/**
 * Just Markdown. The usual `@codemirror/lang-markdown` also brings the HTML, CSS and JavaScript languages,
 * for HTML in notes that is never rendered here.
 */
export const markdown = new Language(defineLanguageFacet(), parser.configure(GFM), [], "markdown");

/** Where editing starts: at a point on screen, or at the end when it began with the keyboard. */
export type EditStart = { x: number; y: number } | "end";

export interface NotesEditorProps {
  text: string;
  /** Null while reading. */
  editing: EditStart | null;
  newLines?: NoteMarks;
  mentions?: readonly TaskMentionRef[];
  taskId?: string;
  boardId?: string;
  onOpenTask?: (identifier: string) => void;
  /** Set before a change the owner asked for, which Ctrl+Z can then take back. */
  undoableRef: RefObject<boolean>;
  onChange: (text: string) => void;
  /** Saves without leaving the field. */
  onCommit: () => void;
  onLeave: (byKey: boolean) => void;
  onEdit?: (start: EditStart) => void;
}

/** Leaves a key to the IME while it is composing. */
const withoutComposition = (command: Command | undefined): Command | undefined =>
  command ? (view) => (view.composing ? false : command(view)) : undefined;

/** What the editor would act on, although the notes are only being read. */
const EDITOR_EVENTS = ["mousedown", "copy", "cut", "paste", "drop", "dragover", "dragstart"] as const;

const closest = (event: Event, selector: string) =>
  event.target instanceof Element ? event.target.closest<HTMLElement>(selector) : null;

/** The notes, rendered as you type: the line with the cursor shows its Markdown, the others don't. */
export default function NotesEditor(props: NotesEditorProps) {
  const qc = useQueryClient();
  const listId = useId();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  /** The text the editor stands for, with its own line breaks. */
  const sourceRef = useRef(props.text);
  const latest = useRef(props);
  latest.current = props;
  const [slots] = useState(() => new SlotHost());
  const { key: scope } = useScope();
  const files = usePaneFiles();
  const filesRef = useRef(files);
  filesRef.current = files;
  const waiting = useUploadsAt("notes");
  /** Their link is in the text, while the list may still hold them for a moment. */
  const placed = useRef(new Set<string>());

  const pickedVersion = useSyncExternalStore(
    subscribeNotePicked,
    getNotePickedSnapshot,
    getNotePickedSnapshot,
  );
  const [mentionTrigger, setMentionTrigger] = useState<MentionTrigger | null>(null);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const dismissedAtRef = useRef<number | null>(null);
  dismissedAtRef.current = dismissedAt;
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [anchorRect, setAnchorRect] = useState<CaretAnchorRect | null>(null);
  const prevQueryRef = useRef<string | null>(null);
  const mentionKeyHandlerRef = useRef<(event: KeyboardEvent) => boolean>(() => false);

  const syncMentionTrigger = useCallback((view: EditorView) => {
    if (view.composing || !isEditing(view.state)) {
      setMentionTrigger(null);
      return;
    }
    const { main } = view.state.selection;
    if (!main.empty) {
      setMentionTrigger(null);
      return;
    }
    const next = detectMentionTrigger(view.state.doc.toString(), main.head);
    if (!next) {
      setMentionTrigger(null);
      setDismissedAt(null);
      return;
    }
    if (dismissedAtRef.current !== null && next.at !== dismissedAtRef.current) {
      setDismissedAt(null);
    }
    setMentionTrigger(next);
  }, []);

  const candidateOpen = Boolean(
    props.editing !== null && mentionTrigger && mentionTrigger.at !== dismissedAt,
  );
  const { tasks: mentionTasks } = useMentionCandidates({
    open: candidateOpen,
    query: mentionTrigger?.query ?? "",
    currentBoardId: props.boardId,
    currentTaskId: props.taskId,
  });

  const closedBySpace = Boolean(
    mentionTrigger && shouldCloseOnSpace(mentionTrigger.query, mentionTasks.length),
  );
  const menuOpen = candidateOpen && !closedBySpace;

  useEffect(() => {
    if (closedBySpace && mentionTrigger && dismissedAt !== mentionTrigger.at) {
      setDismissedAt(mentionTrigger.at);
    }
  }, [closedBySpace, mentionTrigger, dismissedAt]);

  const currentQuery = menuOpen ? (mentionTrigger?.query ?? "") : null;
  useEffect(() => {
    if (currentQuery === prevQueryRef.current) return;
    prevQueryRef.current = currentQuery;
    setActiveTaskId(null);
  }, [currentQuery]);

  const activeIndex = useMemo(() => {
    if (mentionTasks.length === 0 || !activeTaskId) return 0;
    return Math.max(
      mentionTasks.findIndex((t) => t.id === activeTaskId),
      0,
    );
  }, [mentionTasks, activeTaskId]);

  const pickMention = useCallback(
    (task: Task) => {
      const view = viewRef.current;
      const trigger = mentionTrigger;
      if (!view || !trigger) return;
      rememberMention(qc, taskToMentionRef(task));
      const insert = `@${task.identifier} `;
      dismissedAtRef.current = trigger.at;
      setDismissedAt(trigger.at);
      setMentionTrigger(null);
      setActiveTaskId(null);
      view.dispatch({
        changes: { from: trigger.at, to: trigger.end, insert },
        selection: { anchor: trigger.at + insert.length },
        scrollIntoView: true,
        userEvent: "input.complete",
        annotations: isolateHistory.of("full"),
      });
      view.focus();
    },
    [qc, mentionTrigger],
  );

  mentionKeyHandlerRef.current = (event: KeyboardEvent) => {
    if (!menuOpen) return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (mentionTrigger) setDismissedAt(mentionTrigger.at);
      return true;
    }
    if (event.key === "ArrowDown" && mentionTasks.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      const next = (activeIndex + 1) % mentionTasks.length;
      setActiveTaskId(mentionTasks[next]?.id ?? null);
      return true;
    }
    if (event.key === "ArrowUp" && mentionTasks.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      const next = (activeIndex - 1 + mentionTasks.length) % mentionTasks.length;
      setActiveTaskId(mentionTasks[next]?.id ?? null);
      return true;
    }
    if (
      (event.key === "Enter" || event.key === "Tab") &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !event.shiftKey &&
      mentionTasks[activeIndex]
    ) {
      event.preventDefault();
      event.stopPropagation();
      pickMention(mentionTasks[activeIndex]);
      return true;
    }
    return false;
  };

  // Resolve all mention targets in the note (server mentions + freshly picked + cached tasks).
  // biome-ignore lint/correctness/useExhaustiveDependencies: pickedVersion triggers re-resolution on pick
  const baseMentionRefs = useMemo(() => {
    const refs = new Map<string, TaskMentionRef>();
    const add = (key: string, ref: TaskMentionRef) => {
      if (props.taskId && ref.id === props.taskId) return;
      refs.set(key.toUpperCase(), ref);
    };
    for (const ref of props.mentions ?? []) {
      add(ref.text, ref);
      add(ref.identifier, ref);
    }
    const picked = getPickedMentions(qc);
    for (const [key, ref] of picked) {
      if (!refs.has(key)) add(key, ref);
    }
    if (props.text.includes("@")) {
      for (const match of findMentions(props.text)) {
        const resolved = resolveMentionRef(match, {
          mentions: props.mentions,
          picked,
          lookupTask: (id) => lookupCachedMentionRef(qc, id),
          sourceTaskId: props.taskId,
        });
        if (resolved) {
          add(match.text, resolved);
          add(match.identifier, resolved);
        }
      }
    }
    return refs;
  }, [props.mentions, props.text, props.taskId, qc, pickedVersion]);

  const mentionBoardIds = useMemo(() => {
    const ids = new Set<string>();
    for (const ref of baseMentionRefs.values()) {
      if (!ref.deleted && ref.status !== "done" && ref.boardId) ids.add(ref.boardId);
    }
    return [...ids];
  }, [baseMentionRefs]);

  const mentionStageQueries = useQueries({
    queries: mentionBoardIds.map((id) => stagesQuery(id)),
  });
  const stagesByBoard = useMemo(() => {
    const map = new Map<string, BoardStage[]>();
    mentionBoardIds.forEach((id, idx) => {
      const data = mentionStageQueries[idx]?.data;
      if (data) map.set(id, data);
    });
    return map;
  }, [mentionBoardIds, mentionStageQueries]);

  const resolvedMentionMap = useMemo(() => {
    const map = new Map<string, ResolvedNoteMention>();
    for (const [key, ref] of baseMentionRefs) {
      const stages = stagesByBoard.get(ref.boardId) ?? [];
      const stageIndex = ref.stageId ? stages.findIndex((s) => s.id === ref.stageId) : -1;
      const stage = stageIndex >= 0 ? stages[stageIndex] : undefined;
      map.set(key, {
        id: ref.id,
        identifier: ref.identifier,
        title: ref.title,
        status: ref.status,
        deleted: ref.deleted,
        stageIndex: Math.max(stageIndex, 0),
        stageCount: stages.length,
        stageColor: stage?.color ?? null,
        stageEmpty: !stage,
      });
    }
    return map;
  }, [baseMentionRefs, stagesByBoard]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    sourceRef.current = latest.current.text;
    let isPressed = false;
    let leaveAfterPress = false;
    let timer: number | undefined;

    const leave = (byKey: boolean) => {
      if (isEditing(view.state)) latest.current.onLeave(byKey);
    };

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: toDocument(sourceRef.current),
        extensions: [
          markdown,
          livePreview,
          mentionAria,
          slotHost.of(slots),
          uploadMarks,
          noteTheme,
          history(),
          EditorView.lineWrapping,
          placeholder("Write in Markdown"),
          EditorView.contentAttributes.of(
            ({ state }): Record<string, string> =>
              isEditing(state)
                ? {
                    "aria-label": "Edit description",
                    spellcheck: "true",
                    autocorrect: "on",
                    autocapitalize: "sentences",
                    translate: "yes",
                  }
                : { role: "presentation", "aria-multiline": "false", translate: "yes" },
          ),
          EditorView.domEventHandlers({
            // Ctrl+U and the like would style the page, not the text.
            beforeinput: (event) => event.inputType.startsWith("format"),
            keydown: (event) => {
              if (event.isComposing || view.composing || event.keyCode === 229) return false;
              if (mentionKeyHandlerRef.current(event)) return true;
              if (event.key !== "Escape" || !isEditing(view.state)) {
                return false;
              }
              leave(true);
              return true;
            },
            paste: (event) => {
              const { canAttach, add } = filesRef.current;
              const pasted = canAttach && event.clipboardData ? filesToPaste(event.clipboardData) : [];
              if (pasted.length === 0) return false;
              event.preventDefault();
              add("notes", pasted);
              return true;
            },
            compositionend: () => {
              syncMentionTrigger(view);
              return false;
            },
            blur: (event) => {
              if (
                event.relatedTarget instanceof HTMLElement &&
                event.relatedTarget.closest("[data-mention-menu]")
              ) {
                return false;
              }
              setMentionTrigger(null);
              setDismissedAt(null);
              if (
                event.relatedTarget instanceof HTMLElement &&
                event.relatedTarget.closest("[data-notes-attach]")
              ) {
                latest.current.onCommit();
                return false;
              }
              // Switching to another window leaves the field focused in this one.
              if (document.activeElement === view.contentDOM || !isEditing(view.state)) return false;
              latest.current.onCommit();
              // Leaving can move what is below the notes. That waits for a click under way to land.
              if (isPressed) leaveAfterPress = true;
              else leave(false);
              return false;
            },
          }),
          EditorView.updateListener.of((update) => {
            const { list } = update.state.field(uploadMarks);
            if (
              list.length > 0 &&
              (update.docChanged || list !== update.startState.field(uploadMarks).list)
            ) {
              const doc = update.state.doc.toString();
              for (const { id, at } of list) uploads.setAnchor(id, anchorAt(doc, at));
            }
            if (
              (update.docChanged || update.selectionSet) &&
              !update.transactions.some((tr) => tr.annotation(Transaction.remote))
            ) {
              syncMentionTrigger(update.view);
            }
            if (!update.docChanged || update.transactions.some((tr) => tr.annotation(Transaction.remote)))
              return;
            sourceRef.current = applyToSource(sourceRef.current, update.changes);
            latest.current.onChange(sourceRef.current);
            // A checkbox is a whole edit in one click, and a file is one by itself.
            const isWhole = (tr: Transaction) =>
              tr.isUserEvent("input.checkbox") || tr.isUserEvent("input.file");
            if (update.transactions.some(isWhole)) latest.current.onCommit();
          }),
          keymap.of([
            ...noteKeymap.map((binding) => ({
              ...binding,
              run: withoutComposition(binding.run),
              shift: withoutComposition(binding.shift),
            })),
            ...historyKeymap,
            ...standardKeymap,
          ]),
        ],
      }),
    });
    viewRef.current = view;

    const press = () => {
      isPressed = true;
    };
    const release = () => {
      isPressed = false;
      window.clearTimeout(timer);
      // The click comes right after the button is up.
      timer = window.setTimeout(() => {
        if (isEditing(view.state)) view.dispatch({ effects: holdRaw.of(false) });
        if (!leaveAfterPress) return;
        leaveAfterPress = false;
        if (document.activeElement !== view.contentDOM) leave(false);
      });
    };
    const guard = (event: Event) => {
      const isEdited = isEditing(view.state);
      const isMouse = event instanceof MouseEvent && event.type === "mousedown";
      if (isMouse && event.button === 1 && !isEdited) return event.stopPropagation();
      if (isMouse && event.button === 0 && isEdited) {
        // A link or mention opens; the cursor stays where it is.
        if (closest(event, "a[href], [data-mention-link], [data-file]")) event.preventDefault();
        else view.dispatch({ effects: holdRaw.of(true) });
      }
      if (isMouse && closest(event, "[role=checkbox]")) event.preventDefault();
      if (!isEdited) event.stopPropagation();
    };
    const openLink = (event: MouseEvent) => {
      // A file is opened or saved by what draws it.
      if (closest(event, "[data-file]")) return;
      const mention = event.button === 0 ? closest(event, "[data-mention-link]") : null;
      if (mention) {
        const identifier = mention.dataset.mentionLink;
        if (identifier && latest.current.onOpenTask) {
          event.preventDefault();
          event.stopPropagation();
          latest.current.onOpenTask(identifier);
        }
        return;
      }
      const link = event.button === 0 ? closest(event, "a[href]") : null;
      if (!(link instanceof HTMLAnchorElement) || link.dataset.image !== undefined) return;
      if (!isEditing(view.state)) {
        // A note that is only a link has no other text to click to edit it.
        if (latest.current.onEdit && view.state.doc.toString().trim() === (link.textContent ?? "").trim()) {
          event.preventDefault();
          event.stopPropagation();
          latest.current.onEdit({ x: event.clientX, y: event.clientY });
        }
        return;
      }
      event.preventDefault();
      window.open(link.href, "_blank", "noopener,noreferrer");
    };
    const guardIme = (event: KeyboardEvent) => {
      if (
        (event.key === "Escape" || event.key === "Enter") &&
        (event.isComposing || view.composing || event.keyCode === 229)
      ) {
        event.stopPropagation();
      }
    };
    for (const name of EDITOR_EVENTS) host.addEventListener(name, guard, true);
    host.addEventListener("keydown", guardIme, true);
    host.addEventListener("click", openLink);
    window.addEventListener("pointerdown", press, true);
    for (const name of ["pointerup", "pointercancel", "dragend"])
      window.addEventListener(name, release, true);

    return () => {
      // A task closed or switched while typing: what was typed is saved like on any other way out.
      if (isEditing(view.state)) latest.current.onCommit();
      window.clearTimeout(timer);
      window.removeEventListener("pointerdown", press, true);
      for (const name of ["pointerup", "pointercancel", "dragend"]) {
        window.removeEventListener(name, release, true);
      }
      for (const name of EDITOR_EVENTS) host.removeEventListener(name, guard, true);
      host.removeEventListener("keydown", guardIme, true);
      host.removeEventListener("click", openLink);
      viewRef.current = null;
      view.destroy();
    };
  }, [syncMentionTrigger, slots]);

  const { setNotesAnchor } = files;
  const { taskId } = props;
  useEffect(() => {
    if (!taskId) return;
    setNotesAnchor((point) => {
      const view = viewRef.current;
      if (!view) return anchorAt("", 0);
      const { doc, selection } = view.state;
      const at = point
        ? view.posAtCoords(point, false)
        : isEditing(view.state)
          ? selection.main.head
          : doc.length;
      return anchorAt(doc.toString(), at);
    });
    const stop = registerNotes(scope, taskId, (uploadId, link) => {
      const view = viewRef.current;
      const upload = uploads.find(uploadId);
      if (!view || !upload) return false;
      placed.current.add(uploadId);
      view.dispatch(placeUpload(view.state, upload, link));
      return true;
    });
    return () => {
      stop();
      setNotesAnchor(null);
    };
  }, [scope, taskId, setNotesAnchor]);

  // Uploads that began, ended or were there before the notes were opened.
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const { list } = view.state.field(uploadMarks);
    const doc = view.state.doc.toString();
    const wanted = waiting.filter(({ id }) => !placed.current.has(id));
    const set = wanted
      .filter(({ id }) => !list.some((mark) => mark.id === id))
      .map(({ id, anchor }) => ({ id, at: anchor ? findAnchor(doc, anchor) : doc.length }));
    const gone = list.filter(({ id }) => !wanted.some((upload) => upload.id === id));
    if (set.length + gone.length === 0) return;
    view.dispatch({
      effects: [changeUploads.of({ set }), ...gone.map(({ id }) => changeUploads.of({ drop: id }))],
    });
  }, [waiting]);

  // Text that changed elsewhere: only the part that differs is replaced, so the cursor, the selection and
  // the undo history stay with the text around it. What was typed here is already in the editor.
  const { text, newLines, editing, undoableRef } = props;
  useLayoutEffect(() => {
    const view = viewRef.current;
    const isUndoable = undoableRef.current;
    undoableRef.current = false;
    if (!view || text === sourceRef.current) return;
    sourceRef.current = text;
    const before = view.state.doc.toString();
    const after = toDocument(text);
    if (before === after) return;
    view.dispatch({
      changes: changedPart(before, after),
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(isUndoable)],
    });
  }, [text, undoableRef]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setNoteMentions.of(resolvedMentionMap) });
  }, [resolvedMentionMap]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || !newLines) return;
    view.dispatch({
      effects: setNewLines.of(mapMarkedLines(newLines.text, newLines.lines, view.state.doc.toString())),
    });
  }, [newLines]);

  // Keep combobox ARIA roles on the editor content while editing so screen readers announce the @ list.
  const activeOptionId = menuOpen && mentionTasks[activeIndex] ? `${listId}-${activeIndex}` : undefined;
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const attrs: Record<string, string> =
      editing === null
        ? {}
        : menuOpen
          ? {
              role: "combobox",
              "aria-expanded": "true",
              "aria-autocomplete": "list",
              "aria-haspopup": "listbox",
              "aria-controls": listId,
              ...(activeOptionId ? { "aria-activedescendant": activeOptionId } : {}),
            }
          : {
              "aria-expanded": "false",
              "aria-autocomplete": "list",
              "aria-haspopup": "listbox",
            };
    view.dispatch({ effects: setMentionAria.of(attrs) });
  }, [editing, menuOpen, listId, activeOptionId]);

  const refreshAnchor = useCallback(() => {
    const view = viewRef.current;
    if (!view || !menuOpen || !mentionTrigger) {
      setAnchorRect(null);
      return;
    }
    const pos = Math.min(mentionTrigger.at, view.state.doc.length);
    const coords = view.coordsAtPos(pos);
    if (coords) {
      setAnchorRect({ left: coords.left, top: coords.top, bottom: coords.bottom });
    }
  }, [menuOpen, mentionTrigger]);

  useLayoutEffect(() => {
    refreshAnchor();
  }, [refreshAnchor]);

  useEffect(() => {
    if (!menuOpen) return;
    const onScroll = () => refreshAnchor();
    window.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => window.removeEventListener("scroll", onScroll, { capture: true });
  }, [menuOpen, refreshAnchor]);

  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view || isEditing(view.state) === (editing !== null)) return;
    if (editing === null) {
      setMentionTrigger(null);
      setDismissedAt(null);
      view.dispatch({ effects: [setEditing.of(false), holdRaw.of(false)] });
      return;
    }
    let anchor = view.state.doc.length;
    if (editing !== "end") {
      const hit = document.elementFromPoint(editing.x, editing.y);
      const table = hit?.closest<HTMLElement>(".tb-note-grid");
      const codeBlock = hit?.closest<HTMLElement>(".tb-note-code-block");
      anchor =
        table && view.contentDOM.contains(table)
          ? tablePosition(view, table, editing.x, editing.y)
          : codeBlock && view.contentDOM.contains(codeBlock)
            ? codePosition(view, codeBlock, editing.x, editing.y)
            : view.posAtCoords(editing, false);
    }
    view.dispatch({
      effects: setEditing.of(true),
      selection: { anchor },
      scrollIntoView: editing === "end",
    });
    view.focus();
  }, [editing]);

  return (
    <>
      <div ref={hostRef} />
      <Slots host={slots} onDrawn={() => viewRef.current?.requestMeasure()} />
      <MentionMenu
        open={menuOpen}
        listId={listId}
        query={mentionTrigger?.query ?? ""}
        tasks={mentionTasks}
        activeIndex={activeIndex}
        anchorRect={anchorRect}
        currentBoardId={props.boardId}
        onHover={(idx) => setActiveTaskId(mentionTasks[idx]?.id ?? null)}
        onPick={pickMention}
      />
    </>
  );
}
