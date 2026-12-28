import type { ToastInput } from "./Toast";

export type ToastMember = ToastInput & { id: string };
/** One toast. Similar ones in a row share it, with one action for all of them. */
export type ToastEntry = { key: string; members: ToastMember[]; exiting?: boolean };

const MAX_HELD = 3;

/** Toasts that wait below a newer one and come back after it: they were not read yet. */
const isHeld = ({ members }: ToastEntry) =>
  members.some((member) => member.duration === 0 || member.variant === "danger");

/** Adds a toast. Only the last entry is on screen, so a new one replaces it or joins it. */
export function addToast(stack: readonly ToastEntry[], toast: ToastMember): ToastEntry[] {
  const top = stack.at(-1);
  if (top && !top.exiting && toast.group && top.members[0]?.group?.key === toast.group.key) {
    const members = [...top.members.filter((member) => member.id !== toast.id), toast];
    return [...stack.slice(0, -1), { ...top, members }];
  }
  const held = stack.filter((entry) => !entry.exiting && isHeld(entry)).slice(-MAX_HELD);
  return [...held, { key: toast.id, members: [toast] }];
}

/** Takes one toast back, for example because what it announced failed. The last one closes the entry. */
export function dropToast(stack: readonly ToastEntry[], id: string): ToastEntry[] {
  const top = stack.at(-1);
  return stack.flatMap((entry) => {
    if (!entry.members.some((member) => member.id === id)) return [entry];
    const members = entry.members.filter((member) => member.id !== id);
    if (members.length > 0) return [{ ...entry, members }];
    return entry === top ? [{ ...entry, exiting: true }] : [];
  });
}

/** What an entry shows: its only toast, or the words and the joint action of the group. */
export function toastView({ members }: ToastEntry): ToastInput {
  const last = members.at(-1) as ToastMember;
  if (members.length === 1) return last;
  return {
    ...last,
    title: last.group?.title(members.length) ?? last.title,
    description: undefined,
    secondaryAction: undefined,
    action: last.action && {
      label: last.action.label,
      // Newest first, so each undo finds the state it left behind.
      onClick: () => {
        for (const member of [...members].reverse()) void member.action?.onClick();
      },
    },
  };
}

/** How long an undo waits to be used, and how many are kept. */
export const UNDO_TTL_MS = 5 * 60_000;
export const UNDO_LIMIT = 10;

/**
 * What an undo does. `"failed"` means it could not reach the server or got a 5xx, so it can be tried
 * again; `false` means it was skipped on purpose (changed since, gone); anything else means undone.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: void is what an action may return
export type UndoResult = void | boolean | "failed" | Promise<unknown>;

export type UndoStep = {
  run: () => UndoResult;
  /** What came back, for Ctrl+Z when its toast is no longer on screen. */
  restored: string;
  /** The toast this step belongs to; a failed change forgets it. */
  toastId?: string;
  /** Words for the whole group when a grouped toast is gone. */
  groupRestored?: (count: number) => string;
};

/** One undo step. Toasts that group together share an entry, as do saves of one title edit. */
export type UndoEntry = {
  key: string;
  at: number;
  /** The order the action started in, so a failed undo goes back before newer actions. */
  seq: number;
  /** The toast entry whose members undo together. */
  toast?: string;
  /** Oldest first; an undo runs them newest first. */
  steps: UndoStep[];
};

export function pruneUndo(history: readonly UndoEntry[], now: number): UndoEntry[] {
  return history.filter((entry) => now - entry.at < UNDO_TTL_MS);
}

/** Adds one action, or joins a grouped toast that is still being built. */
export function addUndo(
  history: readonly UndoEntry[],
  key: string,
  step: UndoStep,
  now: number,
  seq: number,
  toast?: string,
): UndoEntry[] {
  const live = pruneUndo(history, now);
  const next = live.some((entry) => entry.key === key)
    ? live.map((entry) =>
        entry.key === key ? { ...entry, at: now, seq, steps: [...entry.steps, step] } : entry,
      )
    : [...live, { key, at: now, seq, ...(toast ? { toast } : {}), steps: [step] }];
  return next.sort((a, b) => a.seq - b.seq).slice(-UNDO_LIMIT);
}

/** Replaces an action with the same key, so an edit saved twice stays one undo step. */
export function replaceUndo(
  history: readonly UndoEntry[],
  key: string,
  step: UndoStep,
  now: number,
  seq: number,
): UndoEntry[] {
  const live = pruneUndo(history, now);
  const prev = live.find((entry) => entry.key === key);
  const rest = live.filter((entry) => entry.key !== key);
  const entry: UndoEntry = {
    key,
    at: now,
    seq,
    ...(prev?.toast ? { toast: prev.toast } : {}),
    steps: [step],
  };
  return [...rest, entry].sort((a, b) => a.seq - b.seq).slice(-UNDO_LIMIT);
}

export function forgetUndo(history: readonly UndoEntry[], key: string): UndoEntry[] {
  return history.filter((entry) => entry.key !== key);
}

/** Forgets a toast's action, for example because the change it announced failed. */
export function forgetUndoToast(history: readonly UndoEntry[], toastId: string): UndoEntry[] {
  return history.flatMap((entry) => {
    const steps = entry.steps.filter((step) => step.toastId !== toastId);
    return steps.length > 0 ? [{ ...entry, steps }] : [];
  });
}

/** Takes the newest undo, removing it so it can only ever run once. */
export function takeUndo(
  history: readonly UndoEntry[],
  now: number,
): { history: UndoEntry[]; entry?: UndoEntry; index?: number } {
  const live = pruneUndo(history, now);
  const index = live.length - 1;
  const entry = live[index];
  return entry ? { history: live.slice(0, index), entry, index } : { history: live };
}

/** Puts a failed undo back in its place by its action sequence, ready to try again. */
export function restoreUndo(history: readonly UndoEntry[], entry: UndoEntry, now: number): UndoEntry[] {
  const live = pruneUndo(history, now);
  return [...live, { ...entry, at: now }].sort((a, b) => a.seq - b.seq).slice(-UNDO_LIMIT);
}

const running = new WeakSet<UndoEntry>();

/** Runs every step of an entry newest first, only the first time unless a step has to be tried again. */
export async function runUndo(entry: UndoEntry): Promise<"failed" | boolean> {
  if (running.has(entry)) return false;
  running.add(entry);
  let applied = false;
  for (let i = entry.steps.length - 1; i >= 0; i -= 1) {
    let result: Awaited<ReturnType<UndoStep["run"]>>;
    try {
      result = await (entry.steps[i] as UndoStep).run();
    } catch (error) {
      entry.steps = entry.steps.slice(0, i + 1);
      running.delete(entry);
      throw error;
    }
    if (result === "failed") {
      entry.steps = entry.steps.slice(0, i + 1);
      running.delete(entry);
      return "failed";
    }
    if (result !== false) applied = true;
  }
  return applied;
}

export type UndoQueue = {
  /** Runs `task` after earlier ones. Resolves undefined when dropped because an earlier one failed. */
  push: <T>(task: () => Promise<T>) => Promise<T | undefined>;
  /** Forgets waiting tasks and starts a new chain, for sign-out. */
  reset: () => void;
};

/** Undos run one after another; when one fails, presses still waiting are dropped. */
export function createUndoQueue(): UndoQueue {
  let tail: Promise<unknown> = Promise.resolve();
  let generation = 0;
  const push = <T>(task: () => Promise<T>): Promise<T | undefined> => {
    const gen = generation;
    const result = tail.then(async () => {
      if (gen !== generation) return undefined;
      try {
        const value = await task();
        if (value === "failed" && gen === generation) generation += 1;
        return value;
      } catch (error) {
        if (gen === generation) generation += 1;
        throw error;
      }
    });
    tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const reset = () => {
    generation += 1;
    tail = Promise.resolve();
  };
  return { push, reset };
}

/** Words for the toast shown after Ctrl+Z when its own toast is gone. */
export function restoredMessage(entry: UndoEntry): string {
  const newest = entry.steps.at(-1);
  if (!newest) return "Undone";
  if (entry.steps.length > 1 && newest.groupRestored) {
    return newest.groupRestored(entry.steps.length);
  }
  return newest.restored || "Undone";
}
