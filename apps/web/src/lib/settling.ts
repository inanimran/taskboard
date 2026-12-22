import { CLOSE_MS, type MotionNote, TINT_MS } from "./motion";

export type Settleable = { id: string; parentTaskId?: string | null; status?: string };

/**
 * One row of a list. `held` and `closing` rows are no longer in the data: a held one still shows its check,
 * a closing one makes room. An `opening` one just came. Nothing but a plain or opening row can be used.
 */
export type Entry<T> = { item: T; state?: "held" | "closing" | "opening"; until?: number };
export type Lists<T> = Readonly<Record<string, readonly T[]>>;

/** A task that changed its list, or with `from === to` its place in it. */
export type Move = { id: string; kind: MotionNote["kind"]; from: string; to: string };

export type SettledView<T> = {
  shown: Record<string, Array<Entry<T>>>;
  /** Tasks that wait for their old row to go before they show up in their new list. */
  waiting: ReadonlySet<string>;
  /** Rows to tint, with the time their tint ends. */
  tinted: ReadonlyMap<string, number>;
  /** What this step moved, the tasks whose change it used up, and whether it began to hold any. */
  moves: Move[];
  used: ReadonlySet<string>;
  holds: boolean;
};

/** Above this, rows change place without moving: too much motion says nothing. */
export const MAX_MOVING = 20;

export const isGone = (entry: Entry<unknown>) => entry.state === "held" || entry.state === "closing";

const NONE: ReadonlySet<string> = new Set();

export function plainView<T extends Settleable>(lists: Lists<T>): SettledView<T> {
  const shown = Object.fromEntries(
    Object.entries(lists).map(([key, items]) => [key, items.map((item) => ({ item }))]),
  );
  return { shown, waiting: NONE, tinted: new Map(), moves: [], used: NONE, holds: false };
}

type StepOptions = {
  /** The change behind a task's new place; undefined when it was only fetched again. */
  noteOf: (id: string) => MotionNote | undefined;
  now: number;
  heldUntil: number;
};

/**
 * The next view after the data changed or time passed. Rows that left because of a noted change stay for
 * their moment, in their old place; everything else shows the data as it is.
 */
export function settle<T extends Settleable>(
  prev: SettledView<T>,
  lists: Lists<T>,
  { noteOf, now, heldUntil }: StepOptions,
): SettledView<T> {
  const placeOf = new Map<string, string>();
  for (const [key, items] of Object.entries(lists)) for (const item of items) placeOf.set(item.id, key);

  // What each row that is not in its list any more becomes; null when it just goes.
  const gone = new Map<Entry<T>, Entry<T> | null>();
  const leftNow: Array<{ entry: Entry<T>; from: string; kind: MotionNote["kind"] }> = [];
  const known = new Map<string, { entry: Entry<T>; from: string }>();
  for (const [from, entries] of Object.entries(prev.shown)) {
    for (const entry of entries) if (!isGone(entry)) known.set(entry.item.id, { entry, from });
  }
  const ghosts = new Map<string, Entry<T>["state"]>();
  let releasing = 0;
  for (const [from, entries] of Object.entries(prev.shown)) {
    if (!lists[from]) continue;
    for (const entry of entries) {
      if (placeOf.get(entry.item.id) === from || !isGone(entry)) continue;
      if (entry.state === "closing") {
        gone.set(entry, now >= (entry.until ?? 0) ? null : entry);
      } else if (now >= heldUntil) {
        releasing += 1;
        gone.set(entry, { ...entry, state: "closing", until: now + CLOSE_MS });
      } else gone.set(entry, entry);
      const state = gone.get(entry)?.state;
      if (state) ghosts.set(entry.item.id, state);
    }
  }
  if (releasing > MAX_MOVING) {
    for (const [entry] of gone) if (entry.state === "held") gone.set(entry, null);
  }

  /** A task's own change, or that of the parent it left with. */
  const reasonOf = (id: string, depth = 0): MotionNote["kind"] | undefined => {
    const own = noteOf(id)?.kind;
    if (own || depth > 20) return own;
    const row = known.get(id);
    const parent = row?.entry.item.parentTaskId;
    if (!parent || (known.has(parent) && placeOf.get(parent) === known.get(parent)?.from)) return undefined;
    if (known.has(parent)) return reasonOf(parent, depth + 1);
    return ghosts.has(parent) ? (ghosts.get(parent) === "held" ? "complete" : "move") : undefined;
  };
  for (const { entry, from } of known.values()) {
    if (!lists[from] || placeOf.get(entry.item.id) === from) continue;
    const kind = reasonOf(entry.item.id);
    if (kind && kind !== "drop") leftNow.push({ entry, from, kind });
    else gone.set(entry, null);
  }

  const held = new Set<string>();
  for (const [entry, next] of gone) if (next?.state === "held") held.add(entry.item.id);
  const arrived = new Map<string, MotionNote["kind"] | "waited">();
  for (const [id, to] of placeOf) {
    if (known.get(id)?.from === to || held.has(id)) continue;
    const kind = prev.waiting.has(id) ? "waited" : noteOf(id)?.kind;
    if (kind) arrived.set(id, kind);
  }

  const moving = new Set([...leftNow.map(({ entry }) => entry.item.id), ...arrived.keys()]);
  const still = moving.size > MAX_MOVING;
  let holds = false;
  for (const { entry, kind } of leftNow) {
    // It stays with its check, unless it already had one.
    const stays = kind === "complete" && entry.item.status !== "done";
    if (still) gone.set(entry, null);
    else if (stays) {
      holds = true;
      held.add(entry.item.id);
      gone.set(entry, { item: { ...entry.item, status: "done" }, state: "held" });
    } else gone.set(entry, { item: entry.item, state: "closing", until: now + CLOSE_MS });
  }

  const tinted = new Map([...prev.tinted].filter(([, until]) => until > now));
  const waiting = new Set<string>();
  const shown: Record<string, Array<Entry<T>>> = {};
  const moves: Move[] = [];
  for (const [key, items] of Object.entries(lists)) {
    const before = prev.shown[key] ?? [];
    const old = new Map(before.map((entry) => [entry.item.id, entry]));
    const out: Array<Entry<T>> = [];
    for (const item of items) {
      if (held.has(item.id)) {
        waiting.add(item.id);
        continue;
      }
      const was = old.get(item.id);
      const kind = arrived.get(item.id);
      if (kind) tinted.set(item.id, now + TINT_MS);
      if (kind && !was && !still && kind !== "drop") {
        out.push({ item, state: "opening", until: now + CLOSE_MS });
      } else if (was?.state === "opening" && now < (was.until ?? 0)) out.push({ ...was, item });
      else out.push(was && !was.state && was.item === item ? was : { item });
    }
    const next = withGone(before, out, gone);
    shown[key] = next.length === before.length && next.every((e, i) => e === before[i]) ? before : next;
  }

  if (!still) {
    for (const { entry, from, kind } of leftNow) {
      const { id } = entry.item;
      const to = placeOf.get(id);
      if (to !== undefined && !held.has(id)) moves.push({ id, kind, from, to });
    }
    for (const [key, items] of Object.entries(lists)) {
      const kept = (prev.shown[key] ?? []).filter((e) => !isGone(e) && placeOf.get(e.item.id) === key);
      const stayed = new Set(kept.map((e) => e.item.id));
      const order = items.filter((item) => stayed.has(item.id));
      if (order.every((item, index) => item.id === kept[index]?.item.id)) continue;
      for (const { id } of order) {
        const kind = noteOf(id)?.kind;
        if (!kind) continue;
        tinted.set(id, now + TINT_MS);
        if (kind !== "drop") moves.push({ id, kind, from: key, to: key });
      }
    }
  }
  const used = new Set([...moving, ...moves.map(({ id }) => id)]);
  return { shown, waiting, tinted, moves, used, holds };
}

/** `out` with the rows that are on their way out, each below the row it was below. */
function withGone<T extends Settleable>(
  before: ReadonlyArray<Entry<T>>,
  out: Array<Entry<T>>,
  gone: ReadonlyMap<Entry<T>, Entry<T> | null>,
): Array<Entry<T>> {
  if (!before.some((entry) => gone.get(entry))) return out;
  const live = new Set(out.map((entry) => entry.item.id));
  let above: string | null = null;
  for (const entry of before) {
    const { id } = entry.item;
    const ghost = gone.get(entry);
    if (ghost && !live.has(id)) {
      const at = above === null ? 0 : out.findIndex((other) => other.item.id === above) + 1;
      out.splice(at, 0, ghost);
      live.add(id);
    }
    if (live.has(id)) above = id;
  }
  return out;
}

/** The same view for people who asked for less motion: rows come and go at once, only the tint stays. */
export function withoutMotion<T>(view: SettledView<T>): SettledView<T> {
  const shown = Object.fromEntries(
    Object.entries(view.shown).map(([key, entries]) => [
      key,
      entries.some((entry) => entry.state === "closing" || entry.state === "opening")
        ? entries
            .filter((entry) => entry.state !== "closing")
            .map((entry) => (entry.state === "opening" ? { item: entry.item } : entry))
        : entries,
    ]),
  );
  return { ...view, shown, moves: [] };
}

/** When the view changes next without new data, or null when it is at rest. */
export function nextStepAt(view: SettledView<unknown>, heldUntil: number): number | null {
  let at = Number.POSITIVE_INFINITY;
  for (const until of view.tinted.values()) at = Math.min(at, until);
  for (const entries of Object.values(view.shown)) {
    for (const entry of entries) {
      if (entry.state) at = Math.min(at, entry.state === "held" ? heldUntil : (entry.until ?? 0));
    }
  }
  return Number.isFinite(at) ? at : null;
}
