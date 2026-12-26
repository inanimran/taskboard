import { useEffect, useSyncExternalStore } from "react";

type Loaded<T> = { state: "waiting" | "failed"; module?: undefined } | { state: "ready"; module: T };

export type BackgroundModule<T> = {
  /** Answers whether it is there. */
  preload: () => Promise<boolean>;
  subscribe: (listener: () => void) => () => void;
  get: () => Loaded<T>;
};

/** Code in a file of its own that loads in the background. A failed load is tried again next time. */
export function backgroundModule<T>(load: () => Promise<T>): BackgroundModule<T> {
  let current: Loaded<T> = { state: "waiting" };
  let loading: Promise<boolean> | null = null;
  const listeners = new Set<() => void>();
  const set = (next: Loaded<T>) => {
    current = next;
    for (const listener of listeners) listener();
  };
  return {
    preload: () => {
      loading ??= load().then(
        (module) => {
          set({ state: "ready", module });
          return true;
        },
        () => {
          loading = null;
          set({ state: "failed" });
          return false;
        },
      );
      return loading;
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => current,
  };
}

/** What is loaded so far. Asks for the rest while it is wanted. */
export function useBackgroundModule<T>(source: BackgroundModule<T>, isWanted = true): Loaded<T> {
  const loaded = useSyncExternalStore(source.subscribe, source.get);
  useEffect(() => {
    if (isWanted && source.get().state !== "ready") void source.preload();
  }, [source, isWanted]);
  return loaded;
}
