import { errorMessage } from "../api/client";
import type { ToastAction, ToastInput } from "./Toast";
import {
  addToast,
  addUndo,
  createUndoQueue,
  dropToast,
  forgetUndo,
  forgetUndoToast,
  pruneUndo,
  replaceUndo,
  restoredMessage,
  restoreUndo,
  runUndo,
  type ToastEntry,
  takeUndo,
  type UndoEntry,
  type UndoResult,
  type UndoStep,
} from "./toastStack";

const UNDO_FAILED = "undo-failed";

/**
 * Toasts and what Ctrl+Z can take back, of one workspace or of what is outside all of them. A change
 * keeps the store it was made in, so its toast and its Undo never turn up in another workspace.
 */
export class ToastStore {
  private stack: ToastEntry[] = [];
  private history: UndoEntry[] = [];
  private readonly queue = createUndoQueue();
  private readonly listeners = new Set<() => void>();
  private seq = 0;
  private actionSeq = 0;
  private undoSeq = 0;
  private session = 0;
  private shown = true;
  /** When a toast last came, to show the newest of two stores. */
  touchedAt = 0;

  /** `onHiddenFailure` hears of a failure in a workspace that is not on screen. */
  constructor(private readonly onHiddenFailure?: () => void) {}

  getStack = () => this.stack;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(next: ToastEntry[]) {
    this.stack = next;
    for (const listener of this.listeners) listener();
  }

  /** Whether its toasts are on screen. Only failures wait for that; the rest is old news by then. */
  setShown(shown: boolean) {
    this.shown = shown;
    if (shown) return;
    this.update(this.stack.filter((entry) => entry.members.some(({ variant }) => variant === "danger")));
  }

  toast = (input: ToastInput): string => {
    this.seq += 1;
    const id = input.id ?? `toast-${this.seq}`;
    const action = input.action;
    const wrapped =
      action?.label === "Undo"
        ? {
            ...action,
            onClick: () => {
              this.history = forgetUndoToast(this.history, id);
              return action.onClick();
            },
          }
        : action;
    const next = addToast(this.stack, { ...input, id, ...(wrapped ? { action: wrapped } : {}) });
    const isKept = this.shown || input.variant === "danger";
    if (isKept) {
      this.touchedAt = Date.now();
      this.update(next);
    }
    if (!this.shown && input.variant === "danger") this.onHiddenFailure?.();
    if (action?.label === "Undo") {
      const toastKey = next.at(-1)?.key ?? id;
      const step: UndoStep = {
        run: action.onClick,
        restored:
          input.undoMessage ?? (typeof input.title === "string" ? `Undone: ${input.title}` : "Undone"),
        toastId: id,
        ...(input.group?.undoTitle ? { groupRestored: input.group.undoTitle } : {}),
      };
      this.actionSeq += 1;
      this.history = addUndo(this.history, `toast:${toastKey}`, step, Date.now(), this.actionSeq, toastKey);
    }
    return id;
  };

  private async runEntry(entry: UndoEntry, wasUp: boolean): Promise<"failed" | boolean> {
    const session = this.session;
    const failed = (description?: string) => {
      this.history = restoreUndo(this.history, entry, Date.now());
      this.toast({ id: UNDO_FAILED, title: "Could not undo", description, variant: "danger" });
      return "failed" as const;
    };
    try {
      const result = await runUndo(entry);
      if (session !== this.session) return false;
      if (result === "failed") return failed();
      // An earlier try may still wait to be read; it worked now.
      if (result) this.update(dropToast(this.stack, UNDO_FAILED));
      if (result && !wasUp) this.toast({ title: restoredMessage(entry) });
      return result;
    } catch (error: unknown) {
      if (session !== this.session) return false;
      return failed(errorMessage(error));
    }
  }

  /** Forgets everything, for example when somebody else signs in. */
  clear = () => {
    this.session += 1;
    this.actionSeq = 0;
    this.history = [];
    this.queue.reset();
    this.update([]);
  };

  /** Takes a toast away once it has faded out. */
  remove(key: string) {
    this.update(this.stack.filter((entry) => entry.key !== key));
  }

  close = (key: string) => {
    this.update(this.stack.map((entry) => (entry.key === key ? { ...entry, exiting: true } : entry)));
  };

  private dismissEntry(key: string) {
    if (this.stack.at(-1)?.key === key) this.close(key);
    else this.remove(key);
  }

  runAction = (key: string, action: ToastAction) => {
    const current = this.stack.find((entry) => entry.key === key);
    if (!current || current.exiting) return;
    // Closed first: the action may show a toast of its own, and a quick second press must not run it again.
    this.close(key);
    if (action.label !== "Undo") {
      void Promise.resolve()
        .then(() => action.onClick())
        .catch(() => {});
      return;
    }
    const session = this.session;
    void this.queue.push(async () => {
      if (session !== this.session) return false;
      const entry = this.history.find((other) => other.toast === key);
      // Ctrl+Z got to it first.
      if (!entry) return false;
      this.history = this.history.filter((other) => other !== entry);
      return await this.runEntry(entry, true);
    });
  };

  dismiss = (id: string) => {
    this.history = forgetUndoToast(this.history, id);
    this.update(dropToast(this.stack, id));
  };

  /** Runs the newest undo. Returns false when the history is empty. */
  undoNewest = (): boolean => {
    if (pruneUndo(this.history, Date.now()).length === 0) return false;
    const session = this.session;
    void this.queue.push(async () => {
      if (session !== this.session) return false;
      const taken = takeUndo(this.history, Date.now());
      const entry = taken.entry;
      if (!entry) return false;
      this.history = taken.history;
      const toastEntry = entry.toast ? this.stack.find((item) => item.key === entry.toast) : undefined;
      const wasUp = Boolean(toastEntry && !toastEntry.exiting);
      if (entry.toast) this.dismissEntry(entry.toast);
      return await this.runEntry(entry, wasUp);
    });
    return true;
  };

  /** Adds an undo without a toast. A key replaces an earlier step of the same edit. */
  recordUndo = (entry: { key?: string; run: () => UndoResult; restored: string }): string => {
    const now = Date.now();
    const step: UndoStep = { run: entry.run, restored: entry.restored };
    this.actionSeq += 1;
    let key = entry.key;
    if (key) {
      this.history = replaceUndo(this.history, key, step, now, this.actionSeq);
    } else {
      this.undoSeq += 1;
      key = `undo:${this.undoSeq}`;
      this.history = addUndo(this.history, key, step, now, this.actionSeq);
    }
    return key;
  };

  /** Forgets an undo with this key. */
  forgetUndo = (key: string) => {
    this.history = forgetUndo(this.history, key);
  };
}
