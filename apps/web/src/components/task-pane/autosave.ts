import { isApiError } from "../../api/client";
import {
  type DraftState,
  isDirty,
  isUnsaved,
  keepMine,
  leave,
  openDraft,
  revert,
  saveDone,
  saveFailed,
  savesOnOpen,
  serverChanged,
  startSave,
  takeTheirs,
  typed,
} from "./draftState";
import { type DraftRecord, readDraftRecord, writeDraftRecord } from "./drafts";

const SAVED_BADGE_MS = 1600;

export type AutosaveHandlers = {
  /** Saves `next` if the server still holds `expected`. Answers with the value the server stored. */
  save: (next: string, expected: string, keepalive?: boolean) => Promise<string>;
  /** The server's value, when `error` says it refused a save because that value had changed. */
  currentValue: (error: unknown) => string | null;
  /** Reports a save that did not work; `conflict` when the text was changed elsewhere. */
  onFailed: (failure: { message: string; conflict: boolean; visible: boolean }) => void;
  label: string;
  /** Also save after typing stops for this long. */
  pauseMs?: number;
  /** Whether a stored draft is saved by itself when the field opens. Properties wait for their owner. */
  savesOnOpen?: boolean;
};

export type AutosaveView = {
  text: string;
  theirs: string | null;
  saving: boolean;
  unsaved: boolean;
  savedRecently: boolean;
  error: string | null;
};

/** Fields on screen or still saving, so reopening a task during a save picks up where it was. */
const sessions = new Map<string, AutosaveSession>();

export function openSession(key: string, server: string): AutosaveSession {
  const open = sessions.get(key);
  return open?.isActive ? open : new AutosaveSession(key, server);
}

/** One text field's edits, saves and stored draft. Outlives the component while a save is in flight. */
export class AutosaveSession {
  handlers: AutosaveHandlers | null = null;
  private state: DraftState;
  private view: AutosaveView;
  private error: string | null = null;
  private savedRecently = false;
  private mounted = 0;
  private saveAgain = false;
  private pauseTimer: ReturnType<typeof setTimeout> | undefined;
  private badgeTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();
  /** The stored draft as this field loaded or last wrote it. Another tab may have its own there. */
  private stored: Pick<DraftRecord, "value" | "base" | "sent"> | null;

  constructor(
    private readonly key: string,
    private server: string,
  ) {
    this.stored = readDraftRecord(key);
    this.state = openDraft(server, this.stored);
    this.view = this.buildView();
  }

  get isActive(): boolean {
    return this.mounted > 0 || this.state.sending !== null;
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getView = () => this.view;

  attach = () => {
    this.mounted += 1;
    sessions.set(this.key, this);
    this.store();
    // Only text fields save a stored draft by themselves; a property waits for its owner.
    if (this.handlers?.savesOnOpen && savesOnOpen(this.state)) void this.commit();
    return () => {
      this.mounted -= 1;
      clearTimeout(this.pauseTimer);
      this.release();
    };
  };

  /** Tells the field what the caches now hold for it. */
  receive(server: string) {
    if (server === this.server) return;
    this.server = server;
    this.update(serverChanged(this.state, server));
  }

  type = (text: string) => {
    this.savedRecently = false;
    this.update(typed(this.state, text));
    this.saveAfterPause();
  };

  /** Saves the text if the user changed it. Without a change there is never a request. */
  commit = async (): Promise<void> => {
    clearTimeout(this.pauseTimer);
    if (this.state.sending !== null) {
      this.saveAgain = true;
      return;
    }
    await this.runSave(false);
  };

  /** A best-effort save as the page is hidden or closed; never starts over a save in flight. */
  flush = (): void => {
    // Another tab may have overwritten and removed the shared slot since this one wrote it.
    if (isDirty(this.state) && readDraftRecord(this.key) === null) {
      const record = { value: this.state.text, base: this.state.base, sent: this.state.sent };
      this.stored = record;
      writeDraftRecord(this.key, record);
    }
    if (this.state.sending !== null || !this.handlers) return;
    clearTimeout(this.pauseTimer);
    void this.runSave(true);
  };

  private async runSave(keepalive: boolean): Promise<void> {
    do {
      this.saveAgain = false;
      const started = startSave(this.state);
      if (!started || !this.handlers) break;
      this.error = null;
      this.update(started);
      try {
        const saved = keepalive
          ? await this.handlers.save(started.text, started.base, true)
          : await this.handlers.save(started.text, started.base);
        this.showSaved();
        this.update(saveDone(this.state, saved));
      } catch (err) {
        this.fail(err);
        break;
      }
    } while (this.saveAgain);
    this.release();
  }

  blur = () => {
    this.update(leave(this.state));
    void this.commit();
  };

  revert = () => {
    clearTimeout(this.pauseTimer);
    this.error = null;
    this.update(revert(this.state));
  };

  keepMine = () => {
    this.update(keepMine(this.state));
    void this.commit();
  };

  takeTheirs = () => {
    this.error = null;
    this.update(takeTheirs(this.state));
  };

  private fail(err: unknown) {
    const current = this.handlers?.currentValue(err) ?? null;
    const message = isApiError(err) ? err.message : `Could not save the ${this.handlers?.label}.`;
    const next = current === null ? saveFailed(this.state) : saveFailed(this.state, current);
    const conflict = next.theirs !== null;
    this.error = conflict ? null : message;
    this.update(next);
    if (isDirty(next)) this.handlers?.onFailed({ message, conflict, visible: this.mounted > 0 });
  }

  private saveAfterPause() {
    clearTimeout(this.pauseTimer);
    const pauseMs = this.handlers?.pauseMs;
    if (pauseMs !== undefined) this.pauseTimer = setTimeout(() => void this.commit(), pauseMs);
  }

  private showSaved() {
    this.savedRecently = true;
    clearTimeout(this.badgeTimer);
    this.badgeTimer = setTimeout(() => {
      this.savedRecently = false;
      this.update(this.state);
    }, SAVED_BADGE_MS);
  }

  private release() {
    if (!this.isActive && sessions.get(this.key) === this) sessions.delete(this.key);
  }

  private update(next: DraftState) {
    const changed = next !== this.state;
    this.state = next;
    if (changed) this.store();
    this.view = this.buildView();
    for (const listener of this.listeners) listener();
  }

  /** Keeps unsaved text across reloads and closed panes until the server has it. */
  private store() {
    const { text: value, base, sent } = this.state;
    const mine = this.stored;
    if (isDirty(this.state)) {
      if (mine?.value === value && mine.base === base && mine.sent === sent) return;
      this.stored = { value, base, sent };
      writeDraftRecord(this.key, this.stored);
      return;
    }
    this.stored = null;
    const current = mine && readDraftRecord(this.key);
    if (current && current.value === mine.value && current.base === mine.base && current.sent === mine.sent) {
      writeDraftRecord(this.key, null);
    }
  }

  private buildView(): AutosaveView {
    return {
      text: this.state.text,
      theirs: this.state.theirs,
      saving: this.state.sending !== null,
      unsaved: isUnsaved(this.state),
      savedRecently: this.savedRecently,
      error: isDirty(this.state) ? this.error : null,
    };
  }
}
