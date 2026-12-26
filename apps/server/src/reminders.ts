import { type Ctx, type Db, fireDueReminders, getSettings, purgeTrash } from "@taskboard/core";
import { purgeExpiredSessions } from "@taskboard/platform";
import type { EventHub } from "./events";

const REMINDER_INTERVAL_MS = 60_000;
const SESSION_PURGE_INTERVAL_MS = 60 * 60_000;
const TRASH_PURGE_INTERVAL_MS = 24 * 60 * 60_000;

export type ReminderLoopDeps = {
  db: Db;
  now: () => Date;
  events: EventHub;
};

function systemCtx(db: Db, now: () => Date, events: EventHub): Ctx {
  return {
    db,
    actor: "system",
    now,
    tz: getSettings(db).timezone,
    onChange: (event) => events.publish(event),
  };
}

/** Starts the reminder, session-purge and trash-purge timers; returns a stop function. */
export function startReminderLoop({ db, now, events }: ReminderLoopDeps): () => void {
  const safeTick = (name: string, fn: () => void) => {
    try {
      fn();
    } catch (err) {
      console.error(`[${name}] failed`, err);
    }
  };

  const reminderTick = () =>
    safeTick("reminders", () => {
      const at = now();
      const ctx = systemCtx(db, now, events);
      const fired = fireDueReminders(ctx, at);
      for (const task of fired) events.publish({ type: "reminder", task });
      if (fired.length > 0) console.log(`[reminders] fired ${fired.length}`);
    });

  const sessionTick = () =>
    safeTick("sessions", () => {
      const purged = purgeExpiredSessions(db, now());
      if (purged > 0) console.log(`[sessions] purged ${purged} expired`);
    });

  const trashTick = () =>
    safeTick("trash", () => {
      const purged = purgeTrash(systemCtx(db, now, events));
      if (purged > 0) console.log(`[trash] purged ${purged} rows`);
    });

  reminderTick();
  sessionTick();
  trashTick();

  const timers = [
    setInterval(reminderTick, REMINDER_INTERVAL_MS),
    setInterval(sessionTick, SESSION_PURGE_INTERVAL_MS),
    setInterval(trashTick, TRASH_PURGE_INTERVAL_MS),
  ];

  return () => {
    for (const timer of timers) clearInterval(timer);
  };
}
