import { useCallback, useEffect, useState } from "react";

/** Seconds left on a retry lock, counting down once a second. */
export function useCountdown() {
  const [remaining, setRemaining] = useState(0);

  useEffect(() => {
    if (remaining <= 0) return;
    const timer = window.setInterval(() => {
      setRemaining((value) => (value > 1 ? value - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [remaining]);

  const start = useCallback((seconds: number) => {
    setRemaining(Math.max(0, Math.ceil(seconds)));
  }, []);
  const reset = useCallback(() => setRemaining(0), []);

  return { remaining, start, reset };
}
