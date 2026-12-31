/** Limits and enum values shared by schemas, services and inputs without importing services. */

export const TASK_TITLE_MAX = 500;

export const STAGE_NAME_MAX = 100;
export const DEFAULT_STAGES_MAX = 50;

/** A stage every new board starts with. */
export type DefaultStage = { name: string; color: string | null };

export const DEFAULT_STAGE_NAMES = ["Backlog", "Doing", "Done"] as const;
/** What new boards start with until the owner chooses other stages in Settings. */
export const BUILT_IN_DEFAULT_STAGES: readonly DefaultStage[] = DEFAULT_STAGE_NAMES.map((name) => ({
  name,
  color: null,
}));

export const TRASH_TYPES = ["board", "stage", "task", "comment", "attachment"] as const;
export type TrashType = (typeof TRASH_TYPES)[number];

export const PROPERTY_TYPES = [
  "text",
  "number",
  "select",
  "multi_select",
  "date",
  "checkbox",
  "url",
] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

export const PROPERTY_TEXT_MAX = 2000;
export const PROPERTY_NAME_MAX = 60;
export const BOARD_PROPERTIES_MAX = 20;
export const PROPERTY_OPTIONS_MAX = 50;
