/** A small dot showing an option's colour, muted when it has none. */
export function OptionDot({ color, className }: { color: string | null; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={`${className ?? "h-2 w-2"} shrink-0 rounded-full bg-ink-muted`}
      style={color ? { backgroundColor: color } : undefined}
    />
  );
}
