import type { Task } from "@taskboard/client";
import type { CardFilter } from "./filters";

export type ListRowNode = {
  task: Task;
  depth: number;
  /** Lines for ancestor levels 0..depth-2 that pass this row's full height. */
  above: boolean[];
  /** Whether this row is its parent's last visible child (its own elbow stops at the centre). */
  isLast: boolean;
  hasChildren: boolean;
  expanded: boolean;
  /** Fading out as its group closes; still rendered until the animation ends. */
  closing: boolean;
  /** Newly revealed under a just-opened ancestor. */
  animateIn: boolean;
};

export type BuildListRowsInput = {
  /** Top-level tasks of one group, already filtered and sorted. */
  tasks: readonly Task[];
  /** Direct children of a task, or undefined while they haven't been loaded. */
  subtasksOf: (taskId: string) => Task[] | undefined;
  /** Tasks whose children are shown (or still fading out). */
  expandedIds: ReadonlySet<string>;
  closingIds?: ReadonlySet<string>;
  openingIds?: ReadonlySet<string>;
  /** A filter hides non-matching subtasks only when their main task doesn't match either. */
  filter?: CardFilter | null;
  /** Orders each sibling list; omitted keeps the server's position order. */
  sort?: (tasks: readonly Task[]) => Task[];
  maxDepth?: number;
};

/**
 * Flattens a board List group into its visible rows, inserting loaded subtasks under open
 * parents indented per level. Pure, so the nesting order and lines can be tested directly.
 */
export function buildListRows({
  tasks,
  subtasksOf,
  expandedIds,
  closingIds = EMPTY,
  openingIds = EMPTY,
  filter = null,
  sort,
  maxDepth = 20,
}: BuildListRowsInput): ListRowNode[] {
  const rows: ListRowNode[] = [];
  const sorts = (list: readonly Task[]) => (sort ? sort(list) : [...list]);
  const matches = (task: Task) => !filter || filter(task) !== null;

  const childrenOf = (task: Task): Task[] | undefined => {
    const cached = subtasksOf(task.id);
    return cached ? sorts(cached) : undefined;
  };

  const emit = (
    siblings: readonly Task[],
    depth: number,
    above: boolean[],
    closingAncestor: boolean,
    openingAncestor: boolean,
    showAll: boolean,
  ) => {
    if (depth >= maxDepth) return;
    const visible = showAll ? siblings : siblings.filter(matches);
    visible.forEach((task, index) => {
      const isLast = index === visible.length - 1;
      const closing = closingAncestor || closingIds.has(task.id);
      const expanded = expandedIds.has(task.id) || closingIds.has(task.id);
      const cachedSorted = childrenOf(task);
      const children = cachedSorted ? (showAll ? cachedSorted : cachedSorted.filter(matches)) : undefined;
      const hasChildren = children ? children.length > 0 : task.progress.total > 0;
      rows.push({
        task,
        depth,
        above,
        isLast,
        hasChildren,
        expanded,
        closing: closingAncestor,
        animateIn: openingAncestor,
      });
      if (expanded && children && children.length > 0) {
        const childAbove = depth === 0 ? [] : [...above, !isLast];
        emit(children, depth + 1, childAbove, closing, openingAncestor || openingIds.has(task.id), showAll);
      }
    });
  };

  tasks.forEach((root, index) => {
    const isLast = index === tasks.length - 1;
    const closing = closingIds.has(root.id);
    const expanded = expandedIds.has(root.id) || closing;
    const showAll = matches(root);
    const cachedSorted = childrenOf(root);
    const children = cachedSorted ? (showAll ? cachedSorted : cachedSorted.filter(matches)) : undefined;
    const hasChildren = children ? children.length > 0 : root.progress.total > 0;
    rows.push({
      task: root,
      depth: 0,
      above: [],
      isLast,
      hasChildren,
      expanded,
      closing: false,
      animateIn: false,
    });
    if (expanded && children && children.length > 0) {
      emit(children, 1, [], closing, openingIds.has(root.id), showAll);
    }
  });
  return rows;
}

const EMPTY: ReadonlySet<string> = new Set();
