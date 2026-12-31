import {
  type Ctx,
  type CtxWorkspace,
  createCtx,
  type Db,
  type FileStore,
  fireDueReminders,
  listAllWorkspaces,
  purgeTrash,
  ServiceError,
} from "@taskboard/core";
import { purgeExpiredSessions, purgeOldLinks, purgeServerIdempotencyKeys } from "@taskboard/platform";
import type { EventHub } from "./events";
import { log } from "./log";

const REMINDER_INTERVAL_MS = 60_000;
const SESSION_PURGE_INTERVAL_MS = 60 * 60_000;
const TRASH_PURGE_INTERVAL_MS = 24 * 60 * 60_000;
const FILE_CLEANUP_INTERVAL_MS = 60 * 60_000;

export type ReminderLoopDeps = {
  db: Db;
  now: () => Date;
  events: EventHub;
  files?: FileStore;
  /** Test hook: override timer intervals in milliseconds. */
  intervals?: { reminders?: number; sessions?: number; trash?: number; files?: number };
};

/** A context for work in one workspace that nobody asked for. */
function systemCtx(db: Db, workspace: CtxWorkspace, now: () => Date, events: EventHub): Ctx {
  return createCtx({
    db,
    workspace,
    actor: "system",
    userId: null,
    role: null,
    now,
    tz: workspace.timezone,
    onChange: (event) => {
      const { audience, ...rest } = event;
      events.publish(rest, { ...audience, workspaceIds: [workspace.id] });
    },
    onError: (message, err) => log.error({ component: "events", workspaceId: workspace.id, err }, message),
  });
}

type TickName = "reminders" | "sessions" | "trash" | "files";

/** Starts the timers for reminders, old sessions, the trash and unused files; returns a stop function. */
export function startReminderLoop({
  db,
  now,
  events,
  files,
  intervals,
}: ReminderLoopDeps): () => Promise<void> {
  let stopped = false;
  const inFlight: Record<TickName, boolean> = {
    reminders: false,
    sessions: false,
    trash: false,
    files: false,
  };
  const running = new Set<Promise<void>>();

  const runTick = (component: TickName, fn: () => Promise<void>): void => {
    if (stopped || inFlight[component]) return;
    inFlight[component] = true;
    const execute = async () => {
      try {
        await fn();
      } catch (err) {
        log.error({ component, err }, "failed");
      } finally {
        inFlight[component] = false;
      }
    };
    const promise = execute();
    running.add(promise);
    void promise.finally(() => running.delete(promise));
  };

  /**
   * Runs `fn` in every workspace, one after the other; one that fails does not stop the rest. An
   * archived one stays as it is: no reminders, and nothing is removed from its trash. Only for what
   * changes nothing in it there is `inArchived`.
   */
  const inEachWorkspace = async (
    component: TickName,
    fn: (ctx: Ctx) => Promise<void>,
    inArchived?: (ctx: Ctx) => Promise<void>,
  ): Promise<void> => {
    for (const { archived, ...workspace } of await listAllWorkspaces(db)) {
      if (stopped) return;
      const run = archived ? inArchived : fn;
      if (!run) continue;
      try {
        await run(systemCtx(db, workspace, now, events));
      } catch (err) {
        // Archived since the list was read.
        if (err instanceof ServiceError && err.code === "workspace_archived") continue;
        log.error({ component, workspaceId: workspace.id, err }, "failed");
      }
    }
  };

  const reminderTick = () =>
    runTick("reminders", async () => {
      const at = now();
      await inEachWorkspace("reminders", async (ctx) => {
        const fired = await fireDueReminders(ctx, at);
        for (const { task, recipientId } of fired) {
          events.publish(
            { type: "reminder", task },
            { workspaceIds: [ctx.workspace.id], ...(recipientId ? { userIds: [recipientId] } : {}) },
          );
        }
        if (fired.length > 0)
          log.info({ component: "reminders", workspaceId: ctx.workspace.id }, `fired ${fired.length}`);
      });
    });

  const sessionTick = () =>
    runTick("sessions", async () => {
      const at = now();
      const purged = await purgeExpiredSessions(db, at);
      const links = await purgeOldLinks(db, at);
      await purgeServerIdempotencyKeys(db, at);
      if (purged > 0 || links > 0) {
        log.info({ component: "sessions" }, `purged ${purged} expired, ${links} old links`);
      }
    });

  const trashTick = () =>
    runTick("trash", () =>
      inEachWorkspace("trash", async (ctx) => {
        const purged = await purgeTrash(ctx);
        if (purged > 0)
          log.info({ component: "trash", workspaceId: ctx.workspace.id }, `purged ${purged} rows`);
      }),
    );

  // Also when files are turned off: those from before still go once nothing uses them.
  const fileTick = () =>
    runTick("files", async () => {
      if (!files) return;
      await files.removeUnfinished(now());
      await inEachWorkspace(
        "files",
        async (ctx) => {
          const removed = await files.cleanUp(ctx);
          if (removed > 0)
            log.info(
              { component: "files", workspaceId: ctx.workspace.id },
              `removed ${removed} unused files`,
            );
        },
        files.cleanUpArchived.bind(files),
      );
    });

  reminderTick();
  fileTick();
  sessionTick();
  trashTick();

  const timers = [
    setInterval(reminderTick, intervals?.reminders ?? REMINDER_INTERVAL_MS),
    setInterval(sessionTick, intervals?.sessions ?? SESSION_PURGE_INTERVAL_MS),
    setInterval(trashTick, intervals?.trash ?? TRASH_PURGE_INTERVAL_MS),
    setInterval(fileTick, intervals?.files ?? FILE_CLEANUP_INTERVAL_MS),
  ];

  return async () => {
    stopped = true;
    for (const timer of timers) clearInterval(timer);
    await Promise.allSettled([...running]);
  };
}
