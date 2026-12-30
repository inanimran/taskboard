import { type Db, maxConnections } from "@taskboard/database";

/** Connections writes leave alone, so reads and sign-in are answered while writes wait for each other. */
const RESERVED_CONNECTIONS = 3;
/** Slots a workspace leaves for others that write too, so that many slow writes in it do not hold those up. */
const leftForOthers = (slots: number): number => Math.min(2, Math.floor(slots / 3));
/** How long a workspace counts as one that writes after it did; people pause between two changes. */
const ACTIVE_MS = 10_000;
/** How long a write waits for its turn, and then for each lock. */
export const WRITE_WAIT_MS = 8_000;

/** A write that did not get its turn in time; nothing was written. */
class WriteWaitTimeout extends Error {
  /** Same code as a lock that Postgres did not grant in time. */
  readonly code = "55P03";

  constructor() {
    super("Timed out waiting for other writes to finish");
    this.name = "WriteWaitTimeout";
  }
}

type Slots = {
  free: number;
  /** All slots, which a workspace may have as long as it is the only one that writes. */
  all: number;
  /** How many one workspace may have when others write too. */
  each: number;
  /** When each workspace last asked for a slot or gave one back. */
  activeAt: Map<string, number>;
  taken: Map<string, number>;
  /** Who waits, by workspace. The one whose turn was longest ago comes first. */
  waiting: Map<string, Set<() => void>>;
};
const slotsByDb = new WeakMap<Db, Slots>();

function slotsOf(db: Db): Slots {
  let slots = slotsByDb.get(db);
  if (!slots) {
    const free = Math.max(1, maxConnections(db) - RESERVED_CONNECTIONS);
    slots = {
      free,
      all: free,
      each: free - leftForOthers(free),
      activeAt: new Map(),
      taken: new Map(),
      waiting: new Map(),
    };
    slotsByDb.set(db, slots);
  }
  return slots;
}

const takenBy = (slots: Slots, workspaceId: string): number => slots.taken.get(workspaceId) ?? 0;

function othersWrite(slots: Slots, workspaceId: string): boolean {
  const now = performance.now();
  for (const [id, at] of slots.activeAt) {
    if (id === workspaceId) continue;
    if (slots.taken.has(id) || slots.waiting.has(id) || now - at < ACTIVE_MS) return true;
    slots.activeAt.delete(id);
  }
  return false;
}

const hasRoom = (slots: Slots, workspaceId: string): boolean =>
  slots.free > 0 && takenBy(slots, workspaceId) < (othersWrite(slots, workspaceId) ? slots.each : slots.all);

function take(slots: Slots, workspaceId: string): void {
  slots.free -= 1;
  slots.taken.set(workspaceId, takenBy(slots, workspaceId) + 1);
}

/** Gives free slots to those who wait, one workspace after the other. */
function handOut(slots: Slots): void {
  for (;;) {
    const next = [...slots.waiting].find(([workspaceId]) => hasRoom(slots, workspaceId));
    if (!next) return;
    const [workspaceId, turns] = next;
    const [turn] = turns;
    slots.waiting.delete(workspaceId);
    if (!turn) continue;
    turns.delete(turn);
    if (turns.size) slots.waiting.set(workspaceId, turns);
    take(slots, workspaceId);
    turn();
  }
}

async function takeSlot(slots: Slots, workspaceId: string): Promise<void> {
  slots.activeAt.set(workspaceId, performance.now());
  // Whoever has room never waits: a slot is only left over when nobody waiting may have it.
  if (hasRoom(slots, workspaceId)) return take(slots, workspaceId);
  await new Promise<void>((resolve, reject) => {
    const turn = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      const turns = slots.waiting.get(workspaceId);
      turns?.delete(turn);
      if (!turns?.size) slots.waiting.delete(workspaceId);
      reject(new WriteWaitTimeout());
    }, WRITE_WAIT_MS);
    const turns = slots.waiting.get(workspaceId);
    if (turns) turns.add(turn);
    else slots.waiting.set(workspaceId, new Set([turn]));
  });
}

function returnSlot(slots: Slots, workspaceId: string): void {
  slots.free += 1;
  slots.activeAt.set(workspaceId, performance.now());
  const left = takenBy(slots, workspaceId) - 1;
  if (left > 0) slots.taken.set(workspaceId, left);
  else slots.taken.delete(workspaceId);
  handOut(slots);
}

/**
 * Runs a write transaction once there is room for it. Within a workspace the first to come is the
 * first to be served; between workspaces they take turns.
 */
export async function withWriteSlot<T>(db: Db, workspaceId: string, write: () => Promise<T>): Promise<T> {
  const slots = slotsOf(db);
  await takeSlot(slots, workspaceId);
  try {
    return await write();
  } finally {
    returnSlot(slots, workspaceId);
  }
}
