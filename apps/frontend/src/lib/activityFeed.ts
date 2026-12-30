import type { ActivityFeedEntry, ActivityFeedResult } from "@taskboard/client";
import { dayKey } from "./date";

/** The loaded part of a feed: everything from the newest entry down to where `nextCursor` continues. */
export type Feed = { entries: ActivityFeedEntry[]; nextCursor: string | null };

/** An entry grows at its newest end while its actor keeps going, so its oldest event names it. */
export const entryKey = (entry: ActivityFeedEntry): string => entry.events.at(-1)?.id ?? entry.id;

const sameTask = (a: ActivityFeedEntry["task"], b: ActivityFeedEntry["task"]) =>
  a.title === b.title &&
  a.identifier === b.identifier &&
  a.boardId === b.boardId &&
  a.boardName === b.boardName &&
  a.deleted === b.deleted;

/**
 * Puts the newest page on top of what is loaded, so a refresh costs one page however far someone has
 * scrolled. Undefined when changes are missing in between, and the next page is needed as well.
 * Entries that stay the same keep their identity, and a renamed task is renamed everywhere.
 */
export function mergeNewest(loaded: Feed | undefined, page: Feed): Feed | undefined {
  const newest = loaded?.entries[0];
  if (!loaded || !newest) return page;
  const events = new Set(page.entries.flatMap((entry) => entry.events.map((event) => event.id)));
  const isWhole = page.nextCursor === null;
  if (!isWhole && !events.has(newest.id)) return undefined;

  const older = isWhole
    ? []
    : loaded.entries.filter((entry) => !entry.events.some((event) => events.has(event.id)));
  const known = new Map(loaded.entries.map((entry) => [entry.id, entry]));
  const tasks = new Map<string, ActivityFeedEntry["task"]>();
  for (const { task } of page.entries) tasks.set(task.id, task);
  return {
    entries: [
      ...page.entries.map((entry) => {
        const before = known.get(entry.id);
        const same = before?.events.length === entry.events.length && sameTask(before.task, entry.task);
        return same ? before : entry;
      }),
      ...older.map((entry) => {
        const task = tasks.get(entry.task.id);
        return task && !sameTask(task, entry.task) ? { ...entry, task } : entry;
      }),
    ],
    nextCursor: older.length > 0 ? loaded.nextCursor : page.nextCursor,
  };
}

export const toFeed = ({ entries, nextCursor }: ActivityFeedResult): Feed => ({ entries, nextCursor });

/**
 * Adds the page after `cursor`, unless the feed was replaced while that page was loading. A page may
 * repeat events when the one it goes on from was deleted; those are left out.
 */
export function appendPage(feed: Feed, cursor: string, page: Feed): Feed {
  if (feed.nextCursor !== cursor) return feed;
  const known = new Set(feed.entries.flatMap((entry) => entry.events.map((event) => event.id)));
  const added = page.entries.flatMap((entry) => {
    const events = entry.events.filter((event) => !known.has(event.id));
    if (events.length === entry.events.length) return [entry];
    const [newest] = events;
    return newest ? [{ ...entry, id: newest.id, at: newest.at, events }] : [];
  });
  return { entries: [...feed.entries, ...added], nextCursor: page.nextCursor };
}

/**
 * What the list shows while new entries wait: `held` as it was, followed by older entries loaded since.
 * `waiting` counts the entries that came or grew in the meantime.
 */
export function holdBack(held: ActivityFeedEntry[] | null, entries: ActivityFeedEntry[]) {
  const last = held?.at(-1);
  if (!held || !last) return { shown: entries, waiting: 0 };
  const lastKey = entryKey(last);
  const end = entries.findIndex((entry) => entryKey(entry) === lastKey);
  // Too much happened to continue from here, so the list starts over.
  if (end < 0) return { shown: entries, waiting: 0 };
  const ids = new Set(held.map((entry) => entry.id));
  return {
    shown: [...held, ...entries.slice(end + 1)],
    waiting: entries.slice(0, end + 1).filter((entry) => !ids.has(entry.id)).length,
  };
}

export type FeedRow =
  | { type: "day"; key: string; day: string }
  | { type: "new"; key: string }
  | { type: "entry"; key: string; day: string; entry: ActivityFeedEntry; isNew: boolean };

/** Agents' entries after `since` count as new, the owner's own never do. */
const isUnseen = (entry: ActivityFeedEntry, since: string | null) =>
  since !== null && entry.actorKind === "agent" && entry.at > since;

/** Entries under a heading per day, with a divider below the last one that is new since `since`. */
export function feedRows(entries: ActivityFeedEntry[], tz: string, since: string | null): FeedRow[] {
  const lastNew = entries.findLastIndex((entry) => isUnseen(entry, since));
  const rows: FeedRow[] = [];
  let day = "";
  entries.forEach((entry, index) => {
    if (index > 0 && index === lastNew + 1) rows.push({ type: "new", key: "new" });
    const entryDay = dayKey(new Date(entry.at), tz);
    if (entryDay !== day) {
      day = entryDay;
      rows.push({ type: "day", key: day, day });
    }
    rows.push({ type: "entry", key: entryKey(entry), day, entry, isNew: isUnseen(entry, since) });
  });
  return rows;
}

/**
 * The event to move the seen marker to, or null. The marker covers everything older than itself, so it
 * may only move once the oldest unseen entry was on screen too. `shown` is the range of entries that has
 * been on screen, by index; `complete` says that no older entries are left to load.
 */
export function seenTarget(
  entries: ActivityFeedEntry[],
  marker: string | null,
  shown: { first: number; last: number },
  complete: boolean,
): string | null {
  if (marker === null) return null;
  const agents = entries.flatMap((entry, index) => (entry.actorKind === "agent" ? [{ entry, index }] : []));
  const after = agents.filter(({ entry }) => entry.at > marker);
  // Changes made in the marker's own millisecond can still be unseen.
  const unseen = after.length > 0 ? after : agents.filter(({ entry }) => entry.at === marker);
  const oldest = unseen.at(-1);
  const end = entries.at(-1)?.at ?? "";
  const reachesMarker = complete || end < marker || (after.length > 0 && end === marker);
  if (!oldest || !reachesMarker || oldest.index > shown.last) return null;
  return unseen.find(({ index }) => index >= shown.first)?.entry.id ?? null;
}
