/** Where the keys work: every page with tasks, and the task pane. */
export type TaskPlace = "home" | "board" | "list" | "calendar" | "pane";

type TaskKey = {
  /** The first is the one shown; the others do the same. */
  keys: readonly string[];
  label: string;
  /** Missing means everywhere. */
  only?: readonly TaskPlace[];
};

const PAGES = ["home", "board", "list", "calendar"] as const;

/**
 * The keys that act on a task, for every page and the pane. `TaskKeys` runs them; the shortcuts dialog, the
 * palette, the hint line and `aria-keyshortcuts` read their words and keys from here.
 */
export const TASK_KEYS = {
  next: { keys: ["j", "arrowdown"], label: "Next task", only: PAGES },
  previous: { keys: ["k", "arrowup"], label: "Previous task", only: PAGES },
  left: { keys: ["h", "arrowleft"], label: "Task to the left", only: ["board", "calendar"] },
  right: { keys: ["l", "arrowright"], label: "Task to the right", only: ["board", "calendar"] },
  open: { keys: ["enter"], label: "Open", only: PAGES },
  complete: { keys: ["e"], label: "Complete or reopen" },
  today: { keys: ["t"], label: "Move to today" },
  tomorrow: { keys: ["m"], label: "Move to tomorrow" },
  nextWeek: { keys: ["w"], label: "Move to next week" },
  date: { keys: ["d"], label: "Set date" },
  stage: { keys: ["s"], label: "Set stage" },
  priority: { keys: ["p"], label: "Set priority" },
  labels: { keys: ["b"], label: "Set labels" },
  assignee: { keys: ["u"], label: "Set assignee" },
  assignToMe: { keys: ["i"], label: "Assign to me" },
  editTitle: { keys: ["f2"], label: "Edit title" },
  moveLeft: {
    keys: ["shift+arrowleft"],
    label: "Move to the previous stage or day",
    only: ["board", "list", "calendar"],
  },
  moveRight: {
    keys: ["shift+arrowright"],
    label: "Move to the next stage or day",
    only: ["board", "list", "calendar"],
  },
  moveUp: { keys: ["shift+arrowup"], label: "Move up", only: ["board", "list", "calendar"] },
  moveDown: { keys: ["shift+arrowdown"], label: "Move down", only: ["board", "list", "calendar"] },
  select: { keys: ["x"], label: "Select", only: ["list"] },
  copyForAgent: { keys: ["shift+c"], label: "Copy for agent" },
  delete: { keys: ["delete"], label: "Delete" },
} as const satisfies Record<string, TaskKey>;

export type TaskAction = keyof typeof TASK_KEYS;
export const TASK_ACTIONS = Object.keys(TASK_KEYS) as TaskAction[];

export function worksIn(action: TaskAction, place: TaskPlace): boolean {
  const { only }: TaskKey = TASK_KEYS[action];
  return !only || only.includes(place);
}

/** What to show for an action: its first key. */
export const keyOf = (action: TaskAction): string => TASK_KEYS[action].keys[0];

const ARIA_NAMES: Record<string, string> = {
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  arrowup: "ArrowUp",
  arrowdown: "ArrowDown",
  shift: "Shift",
  enter: "Enter",
  delete: "Delete",
};
const ariaKey = (combo: string) =>
  combo
    .split("+")
    .map((part) => ARIA_NAMES[part] ?? part.toUpperCase())
    .join("+");

/** For a row's `aria-keyshortcuts`: what acts on it, without the keys that only move the focus. */
export const ariaKeysFor = (place: TaskPlace, multiUser = true): string =>
  TASK_ACTIONS.slice(TASK_ACTIONS.indexOf("open"))
    .filter(
      (action) => worksIn(action, place) && (multiUser || (action !== "assignee" && action !== "assignToMe")),
    )
    .map((action) => ariaKey(keyOf(action)))
    .join(" ");

/** The likeliest keys of each page, for the line that teaches them. */
export const HINTS: Record<
  Exclude<TaskPlace, "pane">,
  ReadonlyArray<{ action: TaskAction; word: string }>
> = {
  home: [
    { action: "complete", word: "done" },
    { action: "today", word: "today" },
    { action: "tomorrow", word: "tomorrow" },
    { action: "date", word: "date" },
  ],
  board: [
    { action: "complete", word: "done" },
    { action: "stage", word: "stage" },
    { action: "moveRight", word: "next stage" },
    { action: "date", word: "date" },
  ],
  list: [
    { action: "complete", word: "done" },
    { action: "stage", word: "stage" },
    { action: "date", word: "date" },
    { action: "select", word: "select" },
  ],
  calendar: [
    { action: "complete", word: "done" },
    { action: "tomorrow", word: "tomorrow" },
    { action: "moveRight", word: "next day" },
    { action: "date", word: "date" },
  ],
};

const HINT_USES = 5;

/** Whether the line still has something to teach: it goes for good once each key was used five times. */
export const needsHints = (place: keyof typeof HINTS, used: Readonly<Partial<Record<TaskAction, number>>>) =>
  HINTS[place].some(({ action }) => (used[action] ?? 0) < HINT_USES);
