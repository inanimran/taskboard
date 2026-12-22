import { Link } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { APP_NAME } from "../../lib/appName";
import { cn } from "../../lib/cn";
import { Button, Input } from "../../ui";

export const FIRST_RUN_STAGES = ["To do", "Doing", "Done"] as const;

export interface FirstRunProps {
  /** Creates the workspace's first board with these starter stages. Rejecting shows the error. */
  onCreateBoard: (input: { name: string; stages: string[] }) => Promise<unknown>;
  /** Called after the board was created; the board prompt hides immediately. */
  onCreated?: () => void;
  /** Whether an agent still needs connecting. Hidden when false; defaults to true. */
  showConnectAgent?: boolean;
  className?: string;
}

/**
 * First-run guidance for a brand-new workspace. Each line disappears when its step is done: the
 * board form after creating a board, the agent line once `showConnectAgent` is false.
 */
export function FirstRun({ onCreateBoard, onCreated, showConnectAgent = true, className }: FirstRunProps) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [boardCreated, setBoardCreated] = useState(false);

  if (boardCreated && !showConnectAgent) return null;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError("Enter a name for your board.");
      return;
    }
    setError(null);
    setCreating(true);
    try {
      await onCreateBoard({ name: trimmed, stages: [...FIRST_RUN_STAGES] });
      setBoardCreated(true);
      onCreated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create the board.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className={cn("flex flex-col items-start", className)}>
      {!boardCreated && (
        <div className="w-full">
          <h2 className="text-base font-semibold text-ink">Start with a board</h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Its stages will be {FIRST_RUN_STAGES.join(", ")}. You can rename them later.
          </p>
          <form onSubmit={handleSubmit} className="mt-3 flex max-w-md flex-wrap items-center gap-2">
            <label htmlFor="first-run-board-name" className="sr-only">
              Board name
            </label>
            <Input
              id="first-run-board-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. Website, Personal, Home"
              autoComplete="off"
              maxLength={200}
              disabled={creating}
              invalid={Boolean(error)}
              className="min-w-40 flex-1"
            />
            <Button type="submit" variant="primary" loading={creating} disabled={!name.trim()}>
              Create board
            </Button>
          </form>
          {error && (
            <p role="alert" className="mt-1 text-xs text-danger">
              {error}
            </p>
          )}
        </div>
      )}

      {showConnectAgent && (
        <p className={cn("text-sm text-ink-secondary", !boardCreated && "mt-3")}>
          <Link
            to="/settings"
            hash="mcp"
            className="font-medium text-accent hover:text-accent-hover hover:underline"
          >
            Connect an agent
          </Link>{" "}
          to let it work in this {APP_NAME}.
        </p>
      )}
    </div>
  );
}
