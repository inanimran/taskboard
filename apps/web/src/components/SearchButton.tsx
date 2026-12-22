import { Search } from "lucide-react";
import { Kbd } from "../ui";

/** Opens the command palette. A phone gets the icon alone. */
export function SearchButton({ onOpen, onPreload }: { onOpen: () => void; onPreload: () => void }) {
  return (
    <button
      type="button"
      onPointerEnter={onPreload}
      onFocus={onPreload}
      onClick={onOpen}
      aria-label="Search"
      aria-keyshortcuts="Control+K Meta+K"
      className="group inline-flex h-7 w-7 shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 rounded-[var(--radius-md)] text-sm text-ink-secondary transition-colors duration-100 hover:bg-surface-hover hover:text-ink active:bg-surface-active sm:w-36 sm:justify-start sm:border sm:border-border-strong sm:bg-surface sm:px-2 sm:hover:bg-surface-hover sm:active:bg-surface-active"
    >
      <Search
        className="h-3.5 w-3.5 shrink-0 text-ink-muted transition-colors duration-100 group-hover:text-ink-secondary"
        aria-hidden="true"
      />
      <span className="max-sm:hidden">Search</span>
      <Kbd variant="plain" className="ml-auto max-sm:hidden">
        mod+k
      </Kbd>
    </button>
  );
}
