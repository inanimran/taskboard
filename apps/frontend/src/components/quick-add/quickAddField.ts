import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { findScope, scopeOf, type WorkspaceScope } from "../../api/scope";
import type { PlainDate } from "../../lib/quickAdd";
import {
  draftKeyIn,
  onDraftStorage,
  pruneExpiredDraft,
  readDraft,
  readDraftRecord,
  readDraftRecords,
  subscribeDrafts,
  writeDraftRecord,
} from "../task-pane/drafts";

/** What a quick add holds before it is sent: the text, and what was chosen next to it. */
export type QuickAddValues = {
  text: string;
  boardId: string | null;
  assigneeId: string | null;
  /** The failed add whose text is being edited. */
  failedId: string | null;
  /** Dates in the text that the person turned back into plain words. */
  plainDates: readonly PlainDate[];
};

const EMPTY: QuickAddValues = { text: "", boardId: null, assigneeId: null, failedId: null, plainDates: [] };

/** Drafts of quick adds, each under the place it was typed in, so none turns up in another one. */
const PLACES = "quick-add:";

const placeKey = (scope: Pick<WorkspaceScope, "key">, place: string) =>
  draftKeyIn(scope, `${PLACES}${place}`);

/** Stored as "5-13 20-23". */
const readPlainDates = (stored = ""): PlainDate[] =>
  [...stored.matchAll(/(\d+)-(\d+)/g)].map(([, start, end]) => ({ start: Number(start), end: Number(end) }));

function readValues(key: string): QuickAddValues {
  const record = readDraftRecord(key);
  if (!record?.value.trim()) return EMPTY;
  const { boardId = null, assigneeId = null, failedId = null, plainDates } = record.picked ?? {};
  return { text: record.value, boardId, assigneeId, failedId, plainDates: readPlainDates(plainDates) };
}

/**
 * One quick add on screen. What is typed is stored at once, so it is still there after another page,
 * another workspace or a reload. Another tab may use the same place: this one follows it until its owner
 * types here, and never removes a text it did not write.
 */
export class QuickAddField {
  private values: QuickAddValues;
  /** The stored text as this field last read or wrote it. */
  private stored: string | null;
  private changed = false;
  private readonly key: string;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly scope: WorkspaceScope,
    place: string,
  ) {
    this.key = placeKey(scope, place);
    pruneExpiredDraft(this.key);
    this.values = readValues(this.key);
    this.stored = this.values.text || null;
  }

  get = () => this.values;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set = (patch: Partial<QuickAddValues>): void => {
    const next = { ...this.values, ...patch };
    this.changed = next.text.trim() !== "";
    // Emptying the field ends an edit; what is typed next is something new.
    this.show(this.changed ? next : { ...next, failedId: null, plainDates: [] });
    if (this.changed) this.store();
    else {
      if (this.stored !== null && readDraft(this.key) === this.stored) writeDraftRecord(this.key, null);
      this.stored = null;
    }
  };

  clear = (): void => this.set(EMPTY);

  attach = (): (() => void) => {
    const stop = onDraftStorage(this.key, () => {
      if (this.changed) return;
      const next = readValues(this.key);
      this.stored = next.text || null;
      this.show(next.text ? next : { ...this.values, text: "", failedId: null, plainDates: [] });
    });
    return () => {
      stop();
      // Another tab may have overwritten the text and then sent its own.
      const isOpen = findScope(this.scope.key) === this.scope;
      if (isOpen && this.changed && readDraft(this.key) === null) this.store();
    };
  };

  private show(next: QuickAddValues): void {
    this.values = next;
    for (const listener of this.listeners) listener();
  }

  private store(): void {
    const { text, plainDates, ...ids } = this.values;
    const picked = {
      ...ids,
      plainDates: plainDates.map(({ start, end }) => `${start}-${end}`).join(" ") || null,
    };
    this.stored = text;
    const chosen = Object.entries(picked).filter((entry): entry is [string, string] => entry[1] !== null);
    writeDraftRecord(this.key, { value: text, picked: Object.fromEntries(chosen) });
  }
}

/** The quick add at `place` in the workspace on screen. */
export function useQuickAddField(place: string): { field: QuickAddField; values: QuickAddValues } {
  const qc = useQueryClient();
  const field = useMemo(() => new QuickAddField(scopeOf(qc), place), [qc, place]);
  const values = useSyncExternalStore(field.subscribe, field.get);
  useEffect(() => field.attach(), [field]);
  return { field, values };
}

/** Whether something typed at `place` still waits there. */
export const hasQuickAddText = (scope: Pick<WorkspaceScope, "key">, place: string): boolean =>
  readValues(placeKey(scope, place)).text !== "";

/** What follows `start` in the places that still hold text, such as the days of the calendar. */
export function placesWithText(scope: Pick<WorkspaceScope, "key">, start: string): string[] {
  const found = readDraftRecords(placeKey(scope, start));
  return [...found].flatMap(([rest, { value }]) => (value.trim() ? [rest] : [])).sort();
}

export function usePlacesWithText(start: string): ReadonlySet<string> {
  const scope = scopeOf(useQueryClient());
  const get = () => placesWithText(scope, start).join("\n");
  const found = useSyncExternalStore(subscribeDrafts, get);
  return useMemo(() => new Set(found ? found.split("\n") : []), [found]);
}
