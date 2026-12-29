import { act } from "react";
import { it } from "vitest";

/**
 * Helpers for tests that take many steps, each of which may take long on a slow machine or next to other
 * tests. They wait for what they want to see, never for a fixed time.
 */

/** Far more than any test takes, so only something that never happens runs into it. */
export const TEST_MS = 60_000;
const WAIT_MS = 20_000;

/** The one of the page, also while a test has its own. */
export const realSetTimeout = globalThis.setTimeout;

let running: { stopped: boolean; done: Promise<void> } | undefined;

/** Ends a test that is over at its next step. Vitest itself lets one that ran out of time go on. */
export function step(): void {
  if (!running || running.stopped) throw new Error("This test is over");
}

export function test(name: string, body: () => Promise<void>, limit = TEST_MS): void {
  it(name, { timeout: limit }, async () => {
    const current = { stopped: false, done: Promise.resolve() };
    running = current;
    current.done = body();
    await current.done;
  });
}

/**
 * For `afterEach`, before anything else there: waits until the test really is over. Otherwise one that ran
 * out of time would go on in the next, with its own copy of the modules and with React waiting for it.
 */
export async function stopTest(): Promise<void> {
  if (!running) return;
  running.stopped = true;
  await running.done.catch(() => {});
  running = undefined;
}

/** Lets everything run that is due, and React show it. */
const turn = () => act(async () => void (await new Promise((resolve) => realSetTimeout(resolve, 2))));

/** Waits until `check` no longer throws. */
export async function until(check: () => void): Promise<void> {
  const end = performance.now() + WAIT_MS;
  for (;;) {
    step();
    await turn();
    try {
      return check();
    } catch (error) {
      if (performance.now() > end) throw error;
    }
  }
}
