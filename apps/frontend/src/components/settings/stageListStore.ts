import type { QueryClient } from "@tanstack/react-query";
import type { DefaultStage } from "@taskboard/client";
import { onAccountChange } from "../../api/client";
import { cachedDefaultStages, hasPendingDefaultStages, saveDefaultStages } from "../../api/defaultStages";
import { randomId } from "../../api/ownEvents";
import { onDraftStorage, readDraftRecord, readDraftRecords, writeDraftRecord } from "../task-pane/drafts";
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

/**
 * The list of the "New boards" section. It lives outside the page, so a save that ends after the page
 * is gone still finds its row. Unsaved names are also kept in the browser, one draft per name.
 */
let list: StageList = { rows: [], newNames: [] };
let stored = new Map<string, TypedText>();
const listeners = new Set<() => void>();

const DRAFT = "default-stage:";
const toText = (id: string, record: { value: string; base: string | null; sent: string | null }) => ({
  id,
  text: record.value,
  place: record.base,
  sent: record.sent,
});

export const readStageList = () => list;

export function subscribeStageList(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setStageList(next: StageList): void {
  if (next === list) return;
  list = next;
  const texts = new Map(textsOf(next).map((text) => [text.id, text]));
  for (const id of stored.keys()) {
    if (!texts.has(id)) writeDraftRecord(`${DRAFT}${id}`, null);
  }
  for (const [id, { text, place, sent }] of texts) {
    const before = stored.get(id);
    if (before?.text === text && before.place === place && before.sent === sent) continue;
    writeDraftRecord(`${DRAFT}${id}`, { value: text, base: place, sent });
  }
  stored = texts;
  for (const listener of listeners) listener();
}

function clearStageList(): void {
  stored = new Map();
  list = { rows: [], newNames: [] };
  for (const listener of listeners) listener();
}

onAccountChange(clearStageList);

/** Starts the page's list: the one from before while it is still being saved, or else a new one. */
export function openStageList(stages: DefaultStage[]): void {
  if (hasPendingDefaultStages() && list.rows.length > 0) {
    const newNames = list.newNames.filter(({ text }) => text.trim());
    setStageList(followStages({ ...list, newNames }, stages, randomId));
    return;
  }
  stored = new Map([...readDraftRecords(DRAFT)].map(([id, record]) => [id, toText(id, record)]));
  setStageList(withTexts(freshList(stages, randomId), [...stored.values()]));
}

/** Shows and saves a list. When that fails, its names are unsaved again before this rejects. */
export async function sendStageList(qc: QueryClient, next: StageList): Promise<void> {
  setStageList(next);
  try {
    await saveDefaultStages(qc, stagesOf(next));
    setStageList(confirmNames(list, next));
  } catch (error) {
    const stages = cachedDefaultStages(qc);
    if (stages) setStageList(followStages(list, stages, randomId));
    throw error;
  }
}

/** Follows another tab that changes, saves or drops the same unsaved name. Returns how to stop. */
export function followStoredText(id: string, isEditing: () => boolean): () => void {
  return onDraftStorage(`${DRAFT}${id}`, () => {
    if (isEditing()) return;
    const record = readDraftRecord(`${DRAFT}${id}`);
    // The text is still unsaved, so this tab goes on offering to save it.
    const next = setText(list, id, record?.value ?? null, record !== null);
    // Its place and sent name can differ between tabs. Writing them back would make the tabs answer
    // each other forever, so they count as stored.
    const here = textsOf(next).find((text) => text.id === id);
    if (record)
      stored.set(id, { ...toText(id, record), place: here?.place ?? null, sent: here?.sent ?? null });
    else stored.delete(id);
    setStageList(next);
  });
}
