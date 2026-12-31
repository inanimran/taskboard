import { Link } from "@tanstack/react-router";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { useSettings } from "../../api/hooks";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../api/idempotency";
import { randomId } from "../../api/ownEvents";
import { APP_NAME } from "../../lib/appName";
import { cn } from "../../lib/cn";
import { useTypedText } from "../../lib/unsavedTexts";
import { useCoarsePointer } from "../../lib/useMediaQuery";
import { useWorkspaceParams } from "../../lib/workspace";
import { Button, Input } from "../../ui";

export interface FirstRunProps {
  /** Creates the workspace's first board with the workspace's default stages. Rejecting shows the error. */
  onCreateBoard: (input: { name: string; idempotencyKey?: string }) => Promise<unknown>;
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
  const requestKeyRef = useRef(randomId());
  const inputRef = useRef<HTMLInputElement>(null);
  const coarse = useCoarsePointer();
  const params = useWorkspaceParams();
  const { data: settings } = useSettings();
  const stageNames = settings?.shared.defaultStages.map((stage) => stage.name).join(", ");
  useTypedText("New board", boardCreated ? "" : name);

  useEffect(() => {
    if (!coarse && !boardCreated) inputRef.current?.focus();
  }, [coarse, boardCreated]);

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
      const result = await sendIdempotent(
        requestKeyRef.current,
        (next) => {
          requestKeyRef.current = next;
        },
        (idempotencyKey) => onCreateBoard({ name: trimmed, idempotencyKey }),
      );
      if (!result.ok) {
        setError(
          result.gone
            ? IDEMPOTENCY_GONE_MESSAGE
            : errorMessage(
                result.error,
                result.error instanceof Error ? result.error.message : "Could not create the board.",
              ),
        );
        return;
      }
      requestKeyRef.current = randomId();
      setBoardCreated(true);
      onCreated?.();
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className={cn("flex flex-col items-start", className)}>
      {!boardCreated && (
        <div className="w-full">
          <h2 className="text-base font-semibold text-ink">Start with a board</h2>
          <p className="mt-1 min-h-10 text-sm text-ink-secondary sm:min-h-5">
            {stageNames ? (
              <>Its stages will be {stageNames}. You can rename them later.</>
            ) : (
              <>You can rename the stages later.</>
            )}
          </p>
          <form onSubmit={handleSubmit} className="mt-3 flex max-w-md flex-wrap items-center gap-2">
            <label htmlFor="first-run-board-name" className="sr-only">
              Board name
            </label>
            <Input
              ref={inputRef}
              id="first-run-board-name"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                requestKeyRef.current = randomId();
              }}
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
            to="/$workspaceSlug/settings/keys"
            params={params}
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
