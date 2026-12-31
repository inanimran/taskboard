/**
 * Runs what it is given, at most `count` at once and the rest in turn. One that takes longer than `letGoMs`
 * makes room: a request of somebody who has signed out never ends.
 */
export function atMost(count: number, letGoMs = 10_000) {
  const waiting: (() => void)[] = [];
  let running = 0;
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running >= count) await new Promise<void>((resolve) => waiting.push(resolve));
    running += 1;
    let isOver = false;
    const letGo = () => {
      if (isOver) return;
      isOver = true;
      running -= 1;
      waiting.shift()?.();
    };
    const timer = setTimeout(letGo, letGoMs);
    try {
      return await task();
    } finally {
      clearTimeout(timer);
      letGo();
    }
  };
}
