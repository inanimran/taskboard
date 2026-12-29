import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useMultiUser, useSettings } from "../../api/hooks";
import { type CachedTask, findTaskInCaches, matchesTask } from "../../api/hooks/taskCaches";
import { useCopyForAgent } from "../../lib/agentPrompt";
import { quickDueDay, safeTimezone } from "../../lib/date";
import { useHotkey } from "../../lib/hotkeys";
import { paneKeepsKeys } from "../../lib/lostFocus";
import {
  currentPlace,
  currentSurface,
  type Direction,
  focusedTaskId,
  focusRowElement,
  followTask,
  isInPane,
  onSurfaceChange,
  restoreRowFocus,
  rowOf,
} from "../../lib/taskFocus";
import { TASK_ACTIONS, TASK_KEYS, type TaskAction, worksIn } from "../../lib/taskKeys";
import { useOpenTask } from "../../lib/useOpenTask";
import { useTaskActions } from "../../lib/useTaskActions";
import { noteKeyUse } from "./hints";
import { setMenuOpener } from "./openTaskMenu";
import { currentPane, editTitleOf } from "./paneKeys";
import { type OpenTaskMenu, TaskMenu, type TaskMenuKind } from "./TaskMenu";

/** Above the pages' and the pane's own keys, which keep a key when no task is focused. */
const PRIORITY = 220;
/** While j is held, the pane only opens the task it stops at. */
const FOLLOW_WAIT_MS = 150;

const STEPS: Partial<Record<TaskAction, Direction>> = {
  next: "down",
  previous: "up",
  left: "left",
  right: "right",
};
const MOVES: Partial<Record<TaskAction, Direction>> = {
  moveLeft: "left",
  moveRight: "right",
  moveUp: "up",
  moveDown: "down",
};
const MENUS: Partial<Record<TaskAction, TaskMenuKind>> = {
  date: "date",
  stage: "stage",
  priority: "priority",
  labels: "labels",
  assignee: "assignee",
};
/** After the change is on screen, and before the next key. */
const REFOCUS_MS = 60;
const TASK_ROW = "[data-task-id], [data-home-row]";
const DAYS = { today: "today", tomorrow: "tomorrow", nextWeek: "next-week" } as const;

type Target = { task: CachedTask; el: HTMLElement | null; inPane: boolean };

/** The keys of `TASK_KEYS`, for the focused task on any page and the one in the pane. Mounted once. */
export function TaskKeys({ paneTask }: { paneTask: string | undefined }) {
  const qc = useQueryClient();
  const actions = useTaskActions();
  const copyForAgent = useCopyForAgent();
  const { openTask, closeTask } = useOpenTask();
  const { data: settings } = useSettings();
  const multiUser = useMultiUser();
  const tz = safeTimezone(settings?.personal.timezone);
  const place = useSyncExternalStore(onSurfaceChange, currentPlace);
  const [menu, setMenu] = useState<OpenTaskMenu | null>(null);
  const [said, setSaid] = useState("");
  const followRef = useRef({ timer: 0, at: 0 });
  useEffect(() => () => window.clearTimeout(followRef.current.timer), []);

  /** The task a key acts on: the focused one, the one under the pointer, else the one in the pane. */
  const target = (): Target | null => {
    const active = document.activeElement;
    const focused = focusedTaskId();
    const inPane = isInPane(active) || paneKeepsKeys();
    const onPage = inPane ? undefined : (currentSurface()?.pointed?.() ?? focused);
    const id = onPage ?? (inPane ? focused : undefined) ?? paneTask;
    const task = id ? findTaskInCaches(qc, id) : undefined;
    if (!task) return null;
    const own = active?.closest<HTMLElement>("[data-task-id]") ?? null;
    const isPaneTask = paneTask !== undefined && matchesTask(task, paneTask);
    return {
      task,
      el: inPane ? own : (rowOf(task.id) ?? own),
      inPane: isPaneTask && onPage === undefined,
    };
  };

  const applies = (action: TaskAction, combo: string): boolean => {
    const surface = currentSurface();
    if (surface?.busy?.()) return false;
    if ((action === "assignee" || action === "assignToMe") && !multiUser) return false;
    if (action in STEPS) {
      if (!surface || !worksIn(action, surface.place) || paneKeepsKeys()) return false;
      const active = document.activeElement;
      // On anything but a task the arrows scroll, as everywhere else.
      return !combo.startsWith("arrow") || (!isInPane(active) && Boolean(active?.matches(TASK_ROW)));
    }
    const at = target();
    if (!at) return false;
    if (at.inPane) return worksIn(action, "pane") && !currentPane()?.gone;
    if (surface && !worksIn(action, surface.place)) return false;
    if (action in MOVES) return Boolean(surface?.move) && focusedTaskId() === at.task.id;
    return action !== "select" || Boolean(surface?.select);
  };

  const showInPane = () => {
    const id = focusedTaskId();
    const task = id && !isInPane(document.activeElement) ? findTaskInCaches(qc, id) : undefined;
    if (task && currentPane()) openTask(task.identifier, { replace: true });
  };
  const step = (direction: Direction) => {
    currentSurface()?.step(direction);
    if (!paneTask) return;
    const follow = followRef.current;
    window.clearTimeout(follow.timer);
    if (Date.now() - follow.at > FOLLOW_WAIT_MS) showInPane();
    else follow.timer = window.setTimeout(showInPane, FOLLOW_WAIT_MS);
    follow.at = Date.now();
  };

  const keepFocus = () => {
    const active = document.activeElement;
    if (currentPane() || (active && active !== document.body && !active.closest("[inert]"))) return;
    const surface = currentSurface();
    if (surface && !surface.restoreFocus()) surface.step("down");
  };

  const run = (action: TaskAction) => {
    const direction = STEPS[action];
    if (direction) return step(direction);
    const at = target();
    if (!at) return;
    const { task, inPane } = at;
    const pane = inPane ? currentPane() : null;
    // The keys go on from here, also when the pointer chose the row.
    if (!pane && at.el && focusedTaskId() !== task.id) focusRowElement(at.el);
    noteKeyUse(action);
    // What had it may leave without being one of the page's rows: a reminder, for example.
    if (!pane) window.setTimeout(keepFocus, REFOCUS_MS);

    const menuKind = MENUS[action];
    if (menuKind) {
      return pane ? pane.openField(menuKind) : openMenu(menuKind, task, at.el);
    }
    const move = MOVES[action];
    if (move) {
      followTask(task.id);
      const outcome = currentSurface()?.move?.(task.id, move);
      if (outcome) setSaid(outcome);
      return;
    }
    switch (action) {
      case "open":
        return openTask(task.identifier);
      case "complete":
        return actions.toggleDone(task, task.status !== "done");
      case "today":
      case "tomorrow":
      case "nextWeek":
        if (task.status !== "done") actions.moveToDay(task, quickDueDay(DAYS[action], new Date(), tz));
        return;
      case "editTitle":
        if (!pane) openTask(task.identifier);
        return editTitleOf(task.id);
      case "assignToMe":
        return actions.assignToMe(task);
      case "select":
        return currentSurface()?.select?.(task.id);
      case "copyForAgent":
        return copyForAgent(task.id);
      case "delete": {
        if (pane) return pane.remove();
        const isShown = paneTask && matchesTask(task, paneTask);
        actions.remove(task);
        if (isShown) closeTask();
      }
    }
  };

  const openMenu = (kind: TaskMenuKind, task: CachedTask, el: HTMLElement | null) => {
    if (task.status === "done" && kind === "date") return;
    if (kind === "stage" && !task.stageId) return;
    // The whole row, not just the part of it that takes the focus.
    const row = el?.closest("li") ?? el;
    if (row) setMenu({ kind, task, rect: row.getBoundingClientRect() });
  };
  const latest = useRef({ applies, run, openMenu });
  latest.current = { applies, run, openMenu };
  useEffect(() => {
    setMenuOpener((kind, id) => {
      const task = findTaskInCaches(qc, id);
      if (task) latest.current.openMenu(kind, task, rowOf(id));
    });
    return () => setMenuOpener(null);
  }, [qc]);
  const keys = useMemo(
    () =>
      TASK_ACTIONS.filter((action) => action !== "open").flatMap((action) =>
        TASK_KEYS[action].keys.map((combo) => ({ action, combo })),
      ),
    [],
  );

  return (
    <>
      {keys.map(({ action, combo }) => (
        <TaskKey
          key={combo}
          combo={combo}
          repeats={action === "next" || action === "previous"}
          when={() => latest.current.applies(action, combo)}
          run={() => latest.current.run(action)}
        />
      ))}
      <TaskMenu
        menu={menu}
        actions={{
          ...actions,
          // On the page of its board, a task chosen into another stage keeps the focus.
          setStage: (task, stageId, name) => {
            followTask(task.id);
            actions.setStage(task, stageId, name);
          },
        }}
        onClose={() => setMenu(null)}
        onClosed={() => {
          if (document.activeElement === document.body || document.activeElement === null) restoreRowFocus();
        }}
      />
      <span role="status" className="sr-only" key={place}>
        {said}
      </span>
    </>
  );
}

function TaskKey({
  combo,
  repeats,
  when,
  run,
}: {
  combo: string;
  repeats: boolean;
  when: () => boolean;
  run: () => void;
}) {
  useHotkey(combo, (event) => void ((repeats || !event.repeat) && run()), { priority: PRIORITY, when });
  return null;
}
