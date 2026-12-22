export type HomeRowTask = { id: string; parentTaskId: string | null };

export type HomeRow<T extends HomeRowTask> = {
  task: T;
  depth: number;
  /** Lines for ancestor levels 0..depth-2 that pass this row's full height. */
  above: boolean[];
  isLast: boolean;
  closing: boolean;
  animateIn: boolean;
};

export type GroupHomeOptions = {
  collapsedIds?: ReadonlySet<string>;
  closingIds?: ReadonlySet<string>;
  openingIds?: ReadonlySet<string>;
};

/**
 * Orders one Home section so subtasks whose parent is in the same section sit right under it,
 * indented one step (at any depth), while lone subtasks keep their place. Pure for testing.
 */
export function groupHomeTasks<T extends HomeRowTask>(
  tasks: readonly T[],
  { collapsedIds = EMPTY, closingIds = EMPTY, openingIds = EMPTY }: GroupHomeOptions = {},
): HomeRow<T>[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const childrenOf = new Map<string, T[]>();
  for (const task of tasks) {
    if (!task.parentTaskId || !byId.has(task.parentTaskId)) continue;
    const list = childrenOf.get(task.parentTaskId);
    if (list) list.push(task);
    else childrenOf.set(task.parentTaskId, [task]);
  }
  const rows: HomeRow<T>[] = [];

  const emit = (
    task: T,
    depth: number,
    above: boolean[],
    isLast: boolean,
    closingAncestor: boolean,
    openingAncestor: boolean,
  ) => {
    rows.push({
      task,
      depth,
      above,
      isLast,
      closing: closingAncestor,
      animateIn: openingAncestor,
    });
    const children = childrenOf.get(task.id);
    if (!children) return;
    const collapsed = collapsedIds.has(task.id) && !closingIds.has(task.id);
    if (collapsed) return;
    const childAbove = depth === 0 ? [] : [...above, !isLast];
    const closing = closingAncestor || closingIds.has(task.id);
    const childOpening = openingAncestor || openingIds.has(task.id);
    children.forEach((child, index) => {
      emit(child, depth + 1, childAbove, index === children.length - 1, closing, childOpening);
    });
  };

  const roots = tasks.filter((task) => !task.parentTaskId || !byId.has(task.parentTaskId));
  roots.forEach((task, index) => {
    emit(task, 0, [], index === roots.length - 1, false, false);
  });
  return rows;
}

const EMPTY: ReadonlySet<string> = new Set();
