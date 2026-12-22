import { useCallback, useEffect, useRef, useState } from "react";
import { useReducedMotion } from "../board/useReducedMotion";

const ANIMATION_MS = 150;
type Phase = "closing" | "closed" | "opening";

/** Which main tasks have their subtasks folded away, and which are opening or closing right now. */
export function useNesting() {
  const reducedMotion = useReducedMotion();
  const [phases, setPhases] = useState<ReadonlyMap<string, Phase>>(() => new Map());
  const phasesRef = useRef(phases);
  phasesRef.current = phases;
  const timersRef = useRef(new Map<string, number>());

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) window.clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const toggle = useCallback(
    (id: string) => {
      const set = (phase: Phase | null) =>
        setPhases((current) => {
          const next = new Map(current);
          if (phase) next.set(id, phase);
          else next.delete(id);
          return next;
        });
      const phase = phasesRef.current.get(id);
      const opens = phase === "closed" || phase === "closing";
      const end = opens ? null : "closed";
      window.clearTimeout(timersRef.current.get(id));
      if (reducedMotion) return set(end);
      set(opens ? "opening" : "closing");
      timersRef.current.set(
        id,
        window.setTimeout(() => set(end), ANIMATION_MS),
      );
    },
    [reducedMotion],
  );

  const idsIn = (...wanted: Phase[]) =>
    new Set([...phases].filter(([, phase]) => wanted.includes(phase)).map(([id]) => id));
  return {
    toggle,
    collapsedIds: idsIn("closed", "closing"),
    closingIds: idsIn("closing"),
    openingIds: idsIn("opening"),
  };
}
