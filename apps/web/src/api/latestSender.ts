type Waiter<R> = { resolve: (result: R) => void; reject: (error: unknown) => void };

/**
 * Sends whole values one at a time. While one is on its way only the newest waits, because it already
 * holds the changes before it. For the same reason a failed send only counts when nothing newer
 * follows; otherwise it ends the way the newer one does.
 */
export function createLatestSender<T, R>(send: (value: T) => Promise<R>) {
  const state: { busy: boolean; next: { value: T; waiters: Waiter<R>[] } | null } = {
    busy: false,
    next: null,
  };

  const drain = async () => {
    state.busy = true;
    let waiters: Waiter<R>[] = [];
    while (state.next) {
      const { value, waiters: joined } = state.next;
      state.next = null;
      waiters = [...waiters, ...joined];
      try {
        const result = await send(value);
        for (const waiter of waiters) waiter.resolve(result);
        waiters = [];
      } catch (error) {
        if (state.next) continue;
        // Newest first, so each caller can hand its text back to the change it was built on.
        for (const waiter of waiters.reverse()) waiter.reject(error);
        waiters = [];
      }
    }
    state.busy = false;
  };

  return {
    isBusy: () => state.busy,
    push: (value: T) =>
      new Promise<R>((resolve, reject) => {
        state.next = { value, waiters: [...(state.next?.waiters ?? []), { resolve, reject }] };
        if (!state.busy) void drain();
      }),
  };
}
