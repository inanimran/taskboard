import { arrayMove } from "@dnd-kit/sortable";
import type { DefaultStage } from "@taskboard/client";
import { BUILT_IN_DEFAULT_STAGES } from "@taskboard/core/browser";

/** A stage with an id that stays with it on screen; the saved list has none. */
export type StageRow = {
  id: string;
  stage: DefaultStage;
  /** The name the server has, null for a stage it doesn't have. Another name in `stage` is on its way. */
  saved: string | null;
  /** Text typed for the name that wasn't sent yet. */
  draft: string | null;
  /** Its text could not be saved and waits for another try. */
  failed: boolean;
};

/** A name typed under "Add stage". Once sent, it is a row. */
export type NewName = { id: string; text: string; failed: boolean };

/** What Settings shows: the stages with their unsaved names, and the names of new ones. */
export type StageList = { rows: StageRow[]; newNames: NewName[] };

/** An unsaved name with what is needed to find its stage in another list. */
export type TypedText = {
  id: string;
  text: string;
  /** Position and saved name of its stage as `1:Doing`, null for a new stage. */
  place: string | null;
  /** The name that was sent and may have arrived. */
  sent: string | null;
};

const sameStage = (a: DefaultStage, b: DefaultStage) => a.name === b.name && a.color === b.color;

export const sameStages = (a: readonly DefaultStage[], b: readonly DefaultStage[]) =>
  a.length === b.length && a.every((stage, index) => b[index] && sameStage(stage, b[index]));

export const stagesOf = (list: StageList): DefaultStage[] => list.rows.map((row) => row.stage);

export const freshList = (stages: DefaultStage[], makeId: () => string): StageList => ({
  rows: stages.map((stage) => ({ id: makeId(), stage, saved: stage.name, draft: null, failed: false })),
  newNames: [],
});

/** The name to save, or null when the text is empty or changes nothing. */
export function nameToSave(text: string | null, name: string): string | null {
  const next = text?.trim();
  return next && next !== name ? next : null;
}

const sentName = ({ stage, saved }: StageRow) => (stage.name === saved ? null : stage.name);

/** The newest name of a row that the server doesn't have, or null. */
const unsavedName = (row: StageRow) => nameToSave(row.draft, row.stage.name) ?? sentName(row);

/**
 * The row for each stage of a new list: an unchanged stage keeps its row wherever it went, then one
 * with the same name does, and a renamed one keeps the row of its place.
 */
function matchRows(rows: StageRow[], stages: DefaultStage[]): (StageRow | undefined)[] {
  const free = new Set(rows);
  const matched = new Array<StageRow | undefined>(stages.length).fill(undefined);
  const match = (find: (stage: DefaultStage, here: StageRow | undefined) => StageRow | undefined) => {
    stages.forEach((stage, index) => {
      if (matched[index]) return;
      const here = rows[index];
      const row = find(stage, here && free.has(here) ? here : undefined);
      if (row) free.delete(row);
      matched[index] = row;
    });
  };
  const by = (fits: (row: StageRow, stage: DefaultStage) => boolean) =>
    match((stage, here) => (here && fits(here, stage) ? here : [...free].find((row) => fits(row, stage))));
  by((row, stage) => sameStage(row.stage, stage));
  by((row, stage) => row.saved === stage.name);
  match((_, here) => (here && here.saved !== null ? here : undefined));
  return matched;
}

/**
 * Shows another saved list: a change made elsewhere, or the one from before a failed save. Unsaved
 * names stay with their stage; when that is gone, they become the name of a new one.
 */
export function followStages(list: StageList, stages: DefaultStage[], makeId: () => string): StageList {
  if (sameStages(stagesOf(list), stages)) return list;
  const matched = matchRows(list.rows, stages);
  const rows = stages.map((stage, index): StageRow => {
    const row = matched[index];
    if (!row) return { id: makeId(), stage, saved: stage.name, draft: null, failed: false };
    const refused = nameToSave(sentName(row), stage.name);
    const typed = nameToSave(row.draft, stage.name) !== null;
    return {
      ...row,
      stage,
      saved: stage.name,
      draft: typed ? row.draft : (refused ?? row.draft),
      failed: row.failed || refused !== null,
    };
  });
  const left = list.rows.flatMap((row): NewName[] => {
    const text = matched.includes(row) ? null : unsavedName(row);
    return text === null ? [] : [{ id: row.id, text, failed: row.failed || sentName(row) !== null }];
  });
  return { rows, newNames: [...left, ...list.newNames] };
}

/** Every unsaved name in the list. */
export function textsOf(list: StageList): TypedText[] {
  return [
    ...list.rows.flatMap((row, index): TypedText[] => {
      const text = unsavedName(row);
      const place = row.saved === null ? null : `${index}:${row.saved}`;
      return text === null ? [] : [{ id: row.id, text, place, sent: sentName(row) }];
    }),
    ...list.newNames
      .filter(({ text }) => text.trim())
      .map(({ id, text }) => ({ id, text, place: null, sent: null })),
  ];
}

/** Gives unsaved names back to their stages. The ones without a stage become new names. */
export function withTexts(list: StageList, texts: TypedText[]): StageList {
  const rows = [...list.rows];
  const newNames = [...list.newNames];
  for (const { id, text, place, sent } of texts) {
    const [, at, name] = /^(\d+):([\s\S]*)$/.exec(place ?? "") ?? [];
    const fits = (row: StageRow | undefined, wanted: string | null | undefined) =>
      row !== undefined && row.stage.name === wanted && unsavedName(row) === null;
    let index = fits(rows[Number(at)], name) ? Number(at) : rows.findIndex((row) => fits(row, name));
    if (index < 0) index = rows.findLastIndex((row) => fits(row, sent));
    const row = rows[index];
    if (!row) newNames.push({ id, text, failed: true });
    else if (nameToSave(text, row.stage.name)) rows[index] = { ...row, id, draft: text, failed: true };
  }
  return { rows, newNames };
}

/** Changes the unsaved text of a stage or a new name; null drops it. New text has not failed yet. */
export function setText(list: StageList, id: string, text: string | null, failed = false): StageList {
  return {
    rows: list.rows.map((row) => (row.id === id ? { ...row, draft: text, failed } : row)),
    newNames: list.newNames.flatMap((name) =>
      name.id !== id ? [name] : text === null ? [] : [{ ...name, text, failed }],
    ),
  };
}

/** Puts typed names into the stages to save them, all or only the one with this id. */
export function applyNames(list: StageList, only?: string): StageList {
  const picked = ({ id }: { id: string }) => only === undefined || id === only;
  const rows = list.rows.map((row) => {
    if (!picked(row) || row.draft === null) return row;
    const name = nameToSave(row.draft, row.stage.name) ?? row.stage.name;
    return { ...row, stage: { ...row.stage, name }, draft: null, failed: false };
  });
  const added = list.newNames.filter((name) => picked(name) && name.text.trim());
  return {
    rows: [
      ...rows,
      ...added.map(({ id, text }) => ({
        id,
        stage: { name: text.trim(), color: null },
        saved: null,
        draft: null,
        failed: false,
      })),
    ],
    newNames: list.newNames.filter((name) => !added.includes(name)),
  };
}

/** Notes that the server has the names of `sent`. */
export function confirmNames(list: StageList, sent: StageList): StageList {
  const names = new Map(sent.rows.map((row) => [row.id, row.stage.name]));
  return { ...list, rows: list.rows.map((row) => ({ ...row, saved: names.get(row.id) ?? row.saved })) };
}

/** The list with one stage moved, or null when it stays where it is. */
export function moveRow(list: StageList, id: string, to: number): StageList | null {
  const from = list.rows.findIndex((row) => row.id === id);
  if (from < 0 || from === to || !list.rows[to]) return null;
  return { ...list, rows: arrayMove(list.rows, from, to) };
}

export function recolorRow(list: StageList, id: string, color: string | null): StageList {
  return {
    ...list,
    rows: list.rows.map((row) => (row.id === id ? { ...row, stage: { ...row.stage, color } } : row)),
  };
}

/** The list without one stage, or null when it is the last one. */
export function removeRow(list: StageList, id: string): StageList | null {
  const rows = list.rows.filter((row) => row.id !== id);
  return rows.length === 0 || rows.length === list.rows.length ? null : { ...list, rows };
}

/** Undoes a remove: the stage goes back to its place, and changes made since stay. */
export function restoreStage(stages: DefaultStage[], stage: DefaultStage, index: number): DefaultStage[] {
  return stages.toSpliced(Math.min(index, stages.length), 0, stage);
}

export const builtInStages = (): DefaultStage[] => BUILT_IN_DEFAULT_STAGES.map((stage) => ({ ...stage }));

export const isBuiltIn = (stages: DefaultStage[]) => sameStages(BUILT_IN_DEFAULT_STAGES, stages);

/** Undoes a reset: the list from before, followed by stages added or changed since. */
export function restoreBeforeReset(stages: DefaultStage[], before: DefaultStage[]): DefaultStage[] {
  const known = [...BUILT_IN_DEFAULT_STAGES, ...before];
  return [...before, ...stages.filter((stage) => !known.some((other) => sameStage(other, stage)))];
}
