import { closeDb, openDb } from "@taskboard/database";
import { useTestDb } from "@taskboard/database/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import { withWriteSlot } from "./writeSlots";

/** Writes that run until they are told to finish, in the order in which they got their turn. */
async function slots() {
  const { url } = await useTestDb();
  // As many connections as a server has: seven for writes, of which one workspace may use five next to others.
  const db = await openDb(url, { max: 10, skipMigrations: true, allowExitOnIdle: true });
  onTestFinished(() => closeDb(db));
  const running: { of: string; finish: () => void }[] = [];
  const started: string[] = [];
  const write = (of: string) =>
    withWriteSlot(db, of, async () => {
      started.push(of);
      await new Promise<void>((finish) => running.push({ of, finish }));
    });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const finishOne = async (of: string) => {
    const [next] = running.splice(
      running.findIndex((item) => item.of === of),
      1,
    );
    next?.finish();
    await settle();
  };
  return { write, running, started, settle, finishOne };
}

it("gives everything to a workspace that writes alone, until another one does", async () => {
  const { write, running, started, settle, finishOne } = await slots();
  const flood = Array.from({ length: 50 }, () => write("busy"));
  await settle();
  expect(started).toEqual(Array(7).fill("busy"));

  // The next two slots go to the others although dozens came before them.
  const others = [write("quiet"), write("other")];
  await settle();
  await finishOne("busy");
  await finishOne("busy");
  expect(started.slice(7)).toEqual(["quiet", "other"]);

  // From then on there is room for them at once, also when they pause in between.
  await finishOne("quiet");
  await finishOne("other");
  expect(started).toHaveLength(9);
  others.push(write("quiet"), write("other"));
  await settle();
  expect(started.slice(9)).toEqual(["quiet", "other"]);

  // Now all are taken, and a third one is served in its turn.
  const third = write("third");
  await finishOne("busy");
  await finishOne("busy");
  expect(started.slice(11)).toEqual(["busy", "third"]);
  while (running.length) await finishOne(running[0]?.of ?? "");
  await Promise.all([...flood, ...others, third]);
  expect(started).toHaveLength(55);
});

it("takes all slots back once the others have stopped writing for a while", async () => {
  const { write, running, started, settle, finishOne } = await slots();
  const time = vi.spyOn(performance, "now").mockReturnValue(0);
  try {
    const quiet = write("quiet");
    await settle();
    await finishOne("quiet");
    const flood = Array.from({ length: 20 }, () => write("busy"));
    await settle();
    expect(running).toHaveLength(5);
    time.mockReturnValue(10_000);
    await finishOne("busy");
    expect(running).toHaveLength(7);
    while (running.length) await finishOne("busy");
    await Promise.all([quiet, ...flood]);
    expect(started).toHaveLength(21);
  } finally {
    time.mockRestore();
  }
});

it("gives up after a while, and leaves the turn to somebody else", async () => {
  const { write, running, started, settle, finishOne } = await slots();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const first = Array.from({ length: 10 }, () => write("busy"));
    const outcomes = Promise.allSettled(first);
    await settle();
    const ran = running.length;
    vi.advanceTimersByTime(8_000);
    await settle();
    const later = write("busy");
    while (running.length) await finishOne("busy");
    await later;
    const failed = (await outcomes).flatMap((item) => (item.status === "rejected" ? [item.reason.code] : []));
    expect(failed).toEqual(Array(10 - ran).fill("55P03"));
    expect(started).toHaveLength(ran + 1);
  } finally {
    vi.useRealTimers();
  }
});
