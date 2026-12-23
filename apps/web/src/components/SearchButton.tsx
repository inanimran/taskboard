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
      className="group inline-flex h-7 w-7 shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 rounded-[var(--radius-md)] text-sm text-ink-secondary transition-colors duration-100 hover:bg-surface-hover hover:text-ink active:bg-surface-active sm:w-36 sm:justify-start sm:border sm:border-border-strong sm:bg-surface sm:px-2 sm:hover:bg-surface-hover sm:active:bg-surface-active pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:w-[var(--tb-control-h)] pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:@max-[919px]/bar:w-[var(--tb-control-h)]! pointer-coarse:@max-[919px]/bar:justify-center! pointer-coarse:@max-[919px]/bar:border-0! pointer-coarse:@max-[919px]/bar:bg-transparent! pointer-coarse:@max-[919px]/bar:px-0! @min-[919px]/bar:pointer-coarse:w-44 @min-[919px]/bar:pointer-coarse:px-3"
    >
      <Search
        className="h-3.5 w-3.5 shrink-0 text-ink-muted transition-colors duration-100 group-hover:text-ink-secondary pointer-coarse:h-[var(--tb-icon)] pointer-coarse:w-[var(--tb-icon)]"
        aria-hidden="true"
      />
      <span className="max-sm:hidden pointer-coarse:@max-[919px]/bar:hidden">Search</span>
      <Kbd variant="plain" className="ml-auto max-sm:hidden pointer-coarse:@max-[919px]/bar:hidden">
        mod+k
      </Kbd>
    </button>
  );
}
