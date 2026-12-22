import { Button } from "../../ui";

/** Asks which text to keep when a field with unsaved edits was changed elsewhere. */
export function ConflictNotice({
  label,
  theirs,
  onKeepMine,
  onTakeTheirs,
}: {
  label: string;
  theirs: string;
  onKeepMine: () => void;
  onTakeTheirs: () => void;
}) {
  return (
    <div
      role="status"
      className="space-y-1.5 rounded-[var(--radius-md)] border border-warning/40 bg-warning-soft px-2 py-1.5 text-xs text-ink"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>The {label} changed elsewhere. Your unsaved version is below.</span>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="secondary" onClick={onKeepMine} className="h-6 px-2 text-xs">
            Keep mine
          </Button>
          <Button size="sm" variant="ghost" onClick={onTakeTheirs} className="h-6 px-2 text-xs">
            Use the other
          </Button>
        </div>
      </div>
      <details>
        <summary className="cursor-pointer text-ink-secondary">Show the other version</summary>
        <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-[var(--radius-sm)] bg-surface px-2 py-1.5">
          {theirs || <span className="italic text-ink-muted">Empty</span>}
        </p>
      </details>
    </div>
  );
}

/** A save that failed, with the text still in the field. */
export function SaveError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 px-0.5 text-xs text-danger">
      <span>Not saved: {message}</span>
      <Button size="sm" variant="secondary" onClick={onRetry} className="h-6 px-2 text-xs">
        Retry
      </Button>
    </div>
  );
}
