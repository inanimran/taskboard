/** Limits and enum values shared by schemas, services and inputs without importing services. */

export const TASK_TITLE_MAX = 500;

export const TRASH_TYPES = ["board", "stage", "task", "comment"] as const;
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
