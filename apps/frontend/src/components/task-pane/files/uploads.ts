import { StaleWriteError, type Task, type UploadedFile } from "@taskboard/client";
import { markdownLinkOf } from "@taskboard/core/browser";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import {
  api,
  errorMessage,
  handleUnauthorized,
  isApiError,
  loadMe,
  queryClient,
  whenReleased,
} from "../../../api/client";
import { patchTask } from "../../../api/hooks/taskCaches";
import { queryKeys } from "../../../api/keys";
import { findScope, onScopeLost, type WorkspaceScope } from "../../../api/scope";
import { type Anchor, anchorAt, hasLink, placeLink, withLinkAtEnd } from "../../../lib/linkPlace";
import { isActive, type Upload, type UploadPlace, UploadQueue } from "../../../lib/uploadQueue";
import { type AutosaveSession, openSession } from "../autosave";
import { addToComment, commentKey } from "../commentSends";
import {
  draftKeyIn,
  onDraftsCleared,
  onSignedOutElsewhere,
  readDraftRecord,
  writeDraftRecord,
} from "../drafts";
import { keepCaret } from "../keepCaret";
import type { SaveFailure } from "../saving";

/** Runs the uploads of this tab, and puts the links to the files into the texts they were chosen for. */

/** The description on screen, which puts a link where the upload was started. */
type NotesPlace = (uploadId: string, link: string) => boolean;
const openNotes = new Map<string, NotesPlace>();
const notesKey = (scope: string, taskId: string) => draftKeyIn({ key: scope }, `${taskId}:notes`);

export function registerNotes(scope: string, taskId: string, place: NotesPlace): () => void {
  const key = notesKey(scope, taskId);
  openNotes.set(key, place);
  return () => {
    if (openNotes.get(key) === place) openNotes.delete(key);
  };
}

/** What a scope knows about a file that no task or comment names yet. */
export const rememberFile = ({ qc }: WorkspaceScope, { file }: UploadedFile): void => {
  qc.setQueryData(["file", file.id], file);
};

function refreshTask({ qc }: WorkspaceScope, taskId: string): void {
  void qc.invalidateQueries({ queryKey: queryKeys.activity() });
  void qc.invalidateQueries({
    predicate: ({ queryKey, state }) =>
      queryKey[0] === "task" && queryKey.length === 2 && (state.data as Task | undefined)?.id === taskId,
  });
}

const isIdle = (session: AutosaveSession) =>
  new Promise<void>((resolve) => {
    let stop = () => {};
    const look = () => {
      if (session.getView().saving) return;
      stop();
      resolve();
    };
    stop = session.subscribe(look);
    look();
  });

/** Told when a link went into the person's own text, which could not be saved. */
type KeptListener = (failure: SaveFailure) => void;
const keptListeners = new Set<KeptListener>();
export function onLinkKept(listener: KeptListener): () => void {
  keptListeners.add(listener);
  return () => {
    keptListeners.delete(listener);
  };
}

const MAX_TRIES = 5;

/** The files chosen after this one for the same description, whose places move along. */
function laterThan({ id, scope, taskId }: Upload): Upload[] {
  const all = uploads.all();
  return all
    .slice(all.findIndex((upload) => upload.id === id) + 1)
    .filter((upload) => upload.place === "notes" && upload.scope === scope && upload.taskId === taskId);
}

/**
 * Adds a link to a description that is not on screen, as somebody who opened the task again would: on top of
 * what the server has now, or of the person's own text that is not saved yet. Their text keeps the link even
 * if it cannot be saved. Without any of theirs it fails, and nothing of it stays.
 */
async function addToClosedNotes(scope: WorkspaceScope, upload: Upload, link: string): Promise<void> {
  const { taskId, id } = upload;
  const key = notesKey(scope.key, taskId);
  for (let attempt = 0; attempt < MAX_TRIES; attempt += 1) {
    if (!uploads.find(id) || openNotes.get(key)?.(id, link)) return;
    const task = await scope.api.tasks.get(taskId);
    // Cancelled, or opened again.
    if (!uploads.find(id) || openNotes.get(key)?.(id, link)) return;
    const session = openSession(key, task.notes ?? "");
    if (session.getView().saving) {
      // The last save of the closed pane, or another file that is being added.
      await isIdle(session);
      continue;
    }
    session.receive(task.notes ?? "");
    /** The pane is open after all, only without its editor yet. It shows by itself what becomes of a save. */
    const isOnScreen = session.isMounted;
    let failure: unknown;
    session.handlers ??= {
      label: "notes",
      save: async (notes, expected) => {
        const patch = { notes, expected: { notes: expected } };
        const saved = await scope.api.tasks.update(taskId, patch).catch((error: unknown) => {
          failure = error;
          throw error;
        });
        for (const name of [saved.id, saved.identifier]) scope.qc.setQueryData(queryKeys.task(name), saved);
        return saved.notes ?? "";
      },
      currentValue: (error) => (error instanceof StaleWriteError ? (error.task?.notes ?? "") : null),
      onFailed: () => {},
    };
    const { text: before, unsaved, theirs } = session.getView();
    const isTheirs = unsaved || theirs !== null;
    const detach = session.attach();
    try {
      // A try whose answer got lost has put it there already.
      if (hasLink(before, link)) return;
      const later = laterThan(upload).filter(({ anchor }) => anchor);
      const anchor = upload.anchor ?? anchorAt(before, before.length);
      const placed = placeLink(
        before,
        anchor,
        link,
        later.map((other) => other.anchor as Anchor),
      );
      session.type(placed.text);
      await session.commit();
      const now = session.getView();
      const isSaved = !now.unsaved && now.theirs === null;
      /** Nothing but the link is ours, so nothing is lost by putting it somewhere else. */
      const isOnlyLink = !isTheirs && now.text === placed.text;
      if (isOnlyLink && now.theirs !== null) {
        // Somebody was faster. It goes on top of their text instead.
        session.takeTheirs();
        continue;
      }
      if (isSaved || isOnScreen || !isOnlyLink) {
        later.forEach((other, at) => {
          uploads.setAnchor(other.id, placed.later[at] as Anchor);
        });
        // Never while the pane saves by itself: an older answer could overtake that and look like a conflict.
        if (isSaved && !isOnScreen) refreshTask(scope, taskId);
        if (isSaved || isOnScreen) return;
        const message = errorMessage(failure, "Could not save it.");
        const kept = { task: upload.task, name: "description", message, conflict: now.theirs !== null };
        for (const listener of keptListeners) listener(kept);
        return;
      }
      session.revert();
      throw failure ?? new Error("The description was not saved");
    } finally {
      detach();
    }
  }
  throw new Error("The description keeps changing");
}

async function settle(upload: Upload, done: UploadedFile): Promise<void> {
  const scope = findScope(upload.scope);
  // The workspace is out of reach, and took its uploads along.
  if (!scope) return;
  const { taskId, place } = upload;
  const { attachment, file } = done;
  rememberFile(scope, done);
  if (place === "task") {
    if (attachment) {
      patchTask(scope.qc, taskId, (task) => {
        const known = (task as Task).attachments;
        if (!known || known.some(({ id }) => id === attachment.id)) return task;
        return { ...task, attachments: [...known, attachment] };
      });
    }
    refreshTask(scope, taskId);
    return;
  }
  const link = markdownLinkOf(file);
  if (place === "comment") {
    addToComment(commentKey(scope.key, taskId), link);
    return;
  }
  if (place === "notes") {
    try {
      await addToClosedNotes(scope, upload, link);
    } catch (error) {
      // The task is gone, and its description with it.
      if (!isApiError(error) || error.status !== 404) throw error;
    }
    return;
  }
  const key = draftKeyIn(scope, `${taskId}:comment-edit:${place.slice("edit:".length)}`);
  const draft = readDraftRecord(key);
  if (draft && !hasLink(draft.value, link)) {
    keepCaret(key);
    writeDraftRecord(key, { ...draft, value: withLinkAtEnd(draft.value, link) });
  }
  // Saved in another tab meanwhile, or no room in the browser to keep it.
  if (!hasLink(readDraftRecord(key)?.value ?? "", link))
    throw new Error("The comment is no longer being edited");
}

function storage(): Storage | null {
  try {
    return sessionStorage;
  } catch {
    return null;
  }
}

export const uploads = new UploadQueue({
  send: async ({ scope: key, taskId, place, name, key: idempotencyKey }, file, options) => {
    const scope = findScope(key);
    if (!scope) return await new Promise<never>(() => {});
    try {
      return await scope.api.files.upload(taskId, file, {
        ...options,
        name,
        attach: place === "task",
        idempotencyKey,
      });
    } catch (error) {
      // An upload does not go through the usual requests, so what it says about the session is told here.
      if (
        isApiError(error) &&
        (error.code === "workspace_archived" || error.message === "Workspace not found")
      ) {
        await queryClient
          .fetchQuery({ queryKey: queryKeys.auth, queryFn: loadMe, staleTime: 0 })
          .catch(() => undefined);
      }
      if (isApiError(error) && error.code === "files_off") {
        void queryClient.invalidateQueries({ queryKey: queryKeys.auth });
      }
      throw error;
    }
  },
  settle,
  cancelled: ({ scope: key, taskId, place }) => {
    const scope = findScope(key);
    if (scope && place === "task") setTimeout(() => refreshTask(scope, taskId), 1000);
  },
  isReachable: () =>
    api.auth.setupStatus().then(
      () => true,
      () => false,
    ),
  whenSignedIn: async (isOver) => {
    if (isOver) handleUnauthorized();
    await whenReleased();
  },
  storage: storage(),
});

onDraftsCleared((owner) => uploads.clear(owner));
onScopeLost(({ key }) => uploads.clear(key));
onSignedOutElsewhere(() => {
  uploads.removeAll(() => true);
});
if (typeof window !== "undefined") window.addEventListener("online", uploads.online);

const isSameList = (a: readonly Upload[], b: readonly Upload[]) =>
  a.length === b.length && a.every((upload, at) => upload === b[at]);

/**
 * The uploads of one task, or of one place in it, in the order they were chosen. Stays the same while only
 * others change, so what shows them is left alone.
 */
export function useTaskUploads(scope: string, taskId: string, place?: UploadPlace): readonly Upload[] {
  const read = useMemo(() => {
    let last: readonly Upload[] = [];
    return () => {
      const next = uploads
        .all()
        .filter(
          (upload) =>
            upload.scope === scope && upload.taskId === taskId && (!place || upload.place === place),
        );
      if (!isSameList(last, next)) last = next;
      return last;
    };
  }, [scope, taskId, place]);
  return useSyncExternalStore(uploads.subscribe, read);
}

/** How much of one upload is sent, from 0 to 1. Only its row follows this. */
export const useSent = (id: string): number =>
  useSyncExternalStore(uploads.subscribeSent, () => uploads.sentOf(id));

/** Asks before the page is left while files are on their way: a browser does not keep them. */
export function useLeaveGuard(): void {
  const isBusy = useSyncExternalStore(uploads.subscribe, () => uploads.all().some(isActive));
  useEffect(() => {
    if (!isBusy) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [isBusy]);
}
