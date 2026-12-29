import {
  type Ctx,
  createCtx,
  type Db,
  fireDueReminders,
  loadRequestScope,
  purgeTrash,
} from "@taskboard/core";
import { purgeExpiredSessions, purgeOldUserLinks } from "@taskboard/platform";
import type { EventHub } from "./events";
import { log } from "./log";

const REMINDER_INTERVAL_MS = 60_000;
const SESSION_PURGE_INTERVAL_MS = 60 * 60_000;
const TRASH_PURGE_INTERVAL_MS = 24 * 60 * 60_000;

export type ReminderLoopDeps = {
  db: Db;
  now: () => Date;
  events: EventHub;
  /** Test hook: override timer intervals in milliseconds. */
  intervals?: { reminders?: number; sessions?: number; trash?: number };
};

/** A context for work nobody asked for; null before the first account made a workspace. */
async function systemCtx(db: Db, now: () => Date, events: EventHub): Promise<Ctx | null> {
  const { tz, workspace } = await loadRequestScope(db, null);
  if (!workspace) return null;
  return createCtx({
    db,
    actor: "system",
    userId: null,
    role: null,
    now,
    tz,
    workspace,
    onChange: (event) => {
      const { audience, ...rest } = event;
      events.publish(rest, audience);
    },
    onError: (message, err) => log.error({ component: "events", err }, message),
  });
}

type TickName = "reminders" | "sessions" | "trash";

/** Starts the reminder, session-purge and trash-purge timers; returns a stop function. */
export function startReminderLoop({ db, now, events, intervals }: ReminderLoopDeps): () => Promise<void> {
  let stopped = false;
  const inFlight: Record<TickName, boolean> = { reminders: false, sessions: false, trash: false };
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

  const reminderTick = () =>
    runTick("reminders", async () => {
      const at = now();
      const ctx = await systemCtx(db, now, events);
      if (!ctx) return;
      const fired = await fireDueReminders(ctx, at);
      for (const { task, recipientId } of fired) {
        events.publish({ type: "reminder", task }, recipientId ? { userIds: [recipientId] } : undefined);
      }
      if (fired.length > 0) log.info({ component: "reminders" }, `fired ${fired.length}`);
    });

  const sessionTick = () =>
    runTick("sessions", async () => {
      const at = now();
      const purged = await purgeExpiredSessions(db, at);
      const links = await purgeOldUserLinks(db, at);
      if (purged > 0 || links > 0) {
        log.info({ component: "sessions" }, `purged ${purged} expired, ${links} old links`);
      }
    });

  const trashTick = () =>
    runTick("trash", async () => {
      const ctx = await systemCtx(db, now, events);
      if (!ctx) return;
      const purged = await purgeTrash(ctx);
      if (purged > 0) log.info({ component: "trash" }, `purged ${purged} rows`);
    });

  reminderTick();
  sessionTick();
  trashTick();

  const timers = [
    setInterval(reminderTick, intervals?.reminders ?? REMINDER_INTERVAL_MS),
    setInterval(sessionTick, intervals?.sessions ?? SESSION_PURGE_INTERVAL_MS),
    setInterval(trashTick, intervals?.trash ?? TRASH_PURGE_INTERVAL_MS),
  ];

  return async () => {
    stopped = true;
    for (const timer of timers) clearInterval(timer);
    await Promise.allSettled([...running]);
  };
}
