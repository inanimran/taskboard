import type { QueryClient } from "@tanstack/react-query";
import type { DefaultStage } from "@taskboard/client";
import { cachedDefaultStages, hasPendingDefaultStages, saveDefaultStages } from "../../api/defaultStages";
import { randomId } from "../../api/ownEvents";
import { scopeOf } from "../../api/scope";
import {
  draftKeyIn,
  onDraftStorage,
  readDraftRecord,
  readDraftRecords,
  writeDraftRecord,
} from "../task-pane/drafts";
import {
  confirmNames,
  followStages,
  freshList,
  type StageList,
  setText,
  stagesOf,
  type TypedText,
  textsOf,
  withTexts,
} from "./defaultStages";

const DRAFT = "default-stage:";
const toText = (id: string, record: { value: string; base: string | null; sent: string | null }) => ({
  id,
  text: record.value,
  place: record.base,
  sent: record.sent,
});

/**
 * The list of the "New boards" section of one workspace. It lives outside the page, so a save that ends
 * after the page is gone still finds its row. Unsaved names are also kept in the browser, one draft per
 * name.
 */
class StageListStore {
  private list: StageList = { rows: [], newNames: [] };
  private stored = new Map<string, TypedText>();
  private readonly listeners = new Set<() => void>();
  private readonly draft: string;

  constructor(private readonly qc: QueryClient) {
    this.draft = draftKeyIn(scopeOf(qc), DRAFT);
  }

  read = () => this.list;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  set(next: StageList): void {
    if (next === this.list) return;
    this.list = next;
    const texts = new Map(textsOf(next).map((text) => [text.id, text]));
    for (const id of this.stored.keys()) {
      if (!texts.has(id)) writeDraftRecord(`${this.draft}${id}`, null);
    }
    for (const [id, { text, place, sent }] of texts) {
      const before = this.stored.get(id);
      if (before?.text === text && before.place === place && before.sent === sent) continue;
      writeDraftRecord(`${this.draft}${id}`, { value: text, base: place, sent });
    }
    this.stored = texts;
    for (const listener of this.listeners) listener();
  }

  /** Starts the page's list: the one from before while it is still being saved, or else a new one. */
  open(stages: DefaultStage[]): void {
    if (hasPendingDefaultStages(this.qc) && this.list.rows.length > 0) {
      const newNames = this.list.newNames.filter(({ text }) => text.trim());
      this.set(followStages({ ...this.list, newNames }, stages, randomId));
      return;
    }
    this.stored = new Map([...readDraftRecords(this.draft)].map(([id, record]) => [id, toText(id, record)]));
    this.set(withTexts(freshList(stages, randomId), [...this.stored.values()]));
  }

  /** Shows and saves a list. When that fails, its names are unsaved again before this rejects. */
  async send(next: StageList): Promise<void> {
    this.set(next);
    try {
      await saveDefaultStages(this.qc, stagesOf(next));
      this.set(confirmNames(this.list, next));
    } catch (error) {
      const stages = cachedDefaultStages(this.qc);
      if (stages) this.set(followStages(this.list, stages, randomId));
      throw error;
    }
  }

  /** Follows another tab that changes, saves or drops the same unsaved name. Returns how to stop. */
  follow(id: string, isEditing: () => boolean): () => void {
    return onDraftStorage(`${this.draft}${id}`, () => {
      if (isEditing()) return;
      const record = readDraftRecord(`${this.draft}${id}`);
      // The text is still unsaved, so this tab goes on offering to save it.
      const next = setText(this.list, id, record?.value ?? null, record !== null);
      // Its place and sent name can differ between tabs. Writing them back would make the tabs answer
      // each other forever, so they count as stored.
      const here = textsOf(next).find((text) => text.id === id);
      if (record)
        this.stored.set(id, { ...toText(id, record), place: here?.place ?? null, sent: here?.sent ?? null });
      else this.stored.delete(id);
      this.set(next);
    });
  }
}

const stores = new WeakMap<QueryClient, StageListStore>();

/** The list of the workspace whose data `qc` holds. */
export function stageListOf(qc: QueryClient): StageListStore {
  let store = stores.get(qc);
  if (!store) {
    store = new StageListStore(qc);
    stores.set(qc, store);
  }
  return store;
}
