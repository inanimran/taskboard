import type { Task } from "@taskboard/client";

export const LIST_SM_BREAKPOINT = 640;
export const LIST_LABELS_CONTAINER = 720;
export const LIST_TITLE_MIN = 200;
export const LIST_TITLE_MIN_COMPACT = 140;
export const LIST_INDENT = 16;

export type ListLayoutInput = {
  viewportWidth: number;
  /** Width of the list container, which decides whether the labels column is visible. */
  containerWidth: number;
  hasCustomColumns: boolean;
  propertyWidths: readonly number[];
  multiUser: boolean;
  coarse: boolean;
  dueWidth: number;
  labelsWidth: number;
  idWidth: number;
  maxDepth: number;
};

export type ListLayout = {
  /** Phones without custom columns: two-line rows with no forced width. */
  stacked: boolean;
  showId: boolean;
  showChevron: boolean;
  showLabels: boolean;
  /** Smallest width the row columns need; null lets the list fill its container. */
  minWidth: number | null;
};

/**
 * Decides which list columns are actually visible at this width and how wide the list must be.
 * Hidden columns never count toward the minimum; a default board fits at 1024, while custom columns
 * may still scroll the page sideways.
 */
export function listLayout({
  viewportWidth,
  containerWidth,
  hasCustomColumns,
  propertyWidths,
  multiUser,
  coarse,
  dueWidth,
  labelsWidth,
  idWidth,
  maxDepth,
}: ListLayoutInput): ListLayout {
  const belowSm = viewportWidth < LIST_SM_BREAKPOINT;
  const stacked = belowSm && !hasCustomColumns;
  const showId = !belowSm;
  const showChevron = !belowSm;
  const showLabels = containerWidth >= LIST_LABELS_CONTAINER;
  if (stacked) {
    return { stacked: true, showId: false, showChevron: false, showLabels: false, minWidth: null };
  }
  const columns: number[] = [];
  columns.push(coarse ? 40 : 16); // select
  if (showChevron) columns.push(coarse ? 40 : 16);
  columns.push(coarse ? 40 : 24); // stage circle
  columns.push((viewportWidth >= 1024 ? LIST_TITLE_MIN : LIST_TITLE_MIN_COMPACT) + maxDepth * LIST_INDENT);
  columns.push(coarse ? 40 : 32); // robot and priority
  if (multiUser) columns.push(coarse ? 40 : 24); // assignee
  columns.push(dueWidth);
  columns.push(...propertyWidths);
  if (showLabels && labelsWidth > 0) columns.push(labelsWidth);
  const idPart = showId ? idWidth : 0;
  const gaps = coarse ? 0 : columns.length * 8;
  const padding = coarse ? 10 : 18;
  const total = columns.reduce((sum, width) => sum + width, 0) + gaps + padding + idPart + 20;
  return { stacked: false, showId, showChevron, showLabels, minWidth: Math.ceil(total) };
}

/** Whether a stacked phone row needs its second line. */
export function stackedRowHasMeta(
  task: Pick<Task, "priority" | "dueAt" | "progress" | "needsYou" | "agentChanged">,
): boolean {
  return (
    task.priority !== "none" ||
    Boolean(task.dueAt) ||
    task.progress.total > 0 ||
    Boolean(task.needsYou) ||
    Boolean(task.agentChanged)
  );
}

/** Starting height for a stacked row before the browser measures its real height. */
export function stackedRowEstimate(hasMeta: boolean, coarse: boolean): number {
  if (!hasMeta) return coarse ? 44 : 32;
  return coarse ? 66 : 54;
}
