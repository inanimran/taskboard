import { useEffect, useRef } from "react";

export type RequestClaim = {
  /** Whether this request is still the newest one whose answer may be shown. */
  current: () => boolean;
  /** Frees the slot when this request was the newest one. */
  end: () => void;
};

export type RequestGuard = {
  /** Starts a request unless one is already running; a second click gets null synchronously. */
  begin: () => RequestClaim | null;
  /** Starts a request that makes older answers stale; its own answer is the one shown. */
  beginLatest: () => RequestClaim;
  /** Forgets a running request (for example when its dialog closes); its late answer is ignored. */
  cancel: () => void;
};

export function createRequestGuard(): RequestGuard {
  let generation = 0;
  let running = false;
  const claim = (): RequestClaim => {
    const token = ++generation;
    running = true;
    return {
      current: () => token === generation,
      end: () => {
        if (token === generation) running = false;
      },
    };
  };
  return {
    begin: () => (running ? null : claim()),
    beginLatest: () => claim(),
    cancel: () => {
      generation += 1;
      running = false;
    },
  };
}

/** A stable request guard for one component, cancelled when it unmounts. */
export function useRequestGuard(): RequestGuard {
  const ref = useRef<RequestGuard | null>(null);
  ref.current ??= createRequestGuard();
  useEffect(
    () => () => {
      ref.current?.cancel();
    },
    [],
  );
  return ref.current;
}
