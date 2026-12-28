import { type Db, maxConnections } from "@taskboard/database";

/** Connections writes leave alone, so reads and sign-in are answered while writes wait for each other. */
const RESERVED_CONNECTIONS = 3;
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

type Slots = { free: number; waiting: Set<() => void> };
const slotsByDb = new WeakMap<Db, Slots>();

function slotsOf(db: Db): Slots {
  let slots = slotsByDb.get(db);
  if (!slots) {
    slots = { free: Math.max(1, maxConnections(db) - RESERVED_CONNECTIONS), waiting: new Set() };
    slotsByDb.set(db, slots);
  }
  return slots;
}

async function takeSlot(slots: Slots): Promise<void> {
  if (slots.free > 0) {
    slots.free -= 1;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const turn = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      slots.waiting.delete(turn);
      reject(new WriteWaitTimeout());
    }, WRITE_WAIT_MS);
    slots.waiting.add(turn);
  });
}

function returnSlot(slots: Slots): void {
  const [next] = slots.waiting;
  if (!next) {
    slots.free += 1;
    return;
  }
  slots.waiting.delete(next);
  next();
}

/** Runs a write transaction once fewer than the allowed number are running; first come, first served. */
export async function withWriteSlot<T>(db: Db, write: () => Promise<T>): Promise<T> {
  const slots = slotsOf(db);
  await takeSlot(slots);
  try {
    return await write();
  } finally {
    returnSlot(slots);
  }
}
