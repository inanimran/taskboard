import { createContext, type ReactNode, useContext, useEffect } from "react";
import { createPortal } from "react-dom";

export type TopBarMeta = {
  title: string;
  /** The page in the title of the browser tab, where it says more than the top bar. */
  tab?: string;
};

type TopBarContextValue = {
  setMeta: (meta: TopBarMeta) => void;
  titleContainer: HTMLDivElement | null;
  actionsContainer: HTMLDivElement | null;
  rowContainer: HTMLDivElement | null;
};

export const TopBarContext = createContext<TopBarContextValue | null>(null);

export function useTopBar(title: string, tab = title) {
  const ctx = useContext(TopBarContext);
  useEffect(() => {
    ctx?.setMeta({ title, tab });
  }, [ctx, title, tab]);
}

/** Replaces the plain title in the top bar, for a page that has its heading there. */
export function TopBarTitle({ children }: { children: ReactNode }) {
  const ctx = useContext(TopBarContext);
  if (!ctx?.titleContainer) return null;
  return createPortal(children, ctx.titleContainer);
}

/** A row between the top bar and the page that stays put while the page scrolls. */
export function TopBarRow({ children }: { children: ReactNode }) {
  const ctx = useContext(TopBarContext);
  if (!ctx?.rowContainer) return null;
  return createPortal(children, ctx.rowContainer);
}

export function TopBarActions({ children }: { children: ReactNode }) {
  const ctx = useContext(TopBarContext);
  if (!ctx?.actionsContainer) return null;
  return createPortal(children, ctx.actionsContainer);
}
