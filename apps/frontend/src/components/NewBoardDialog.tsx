import { useNavigate } from "@tanstack/react-router";
import type { BoardCreated } from "@taskboard/client";
import { type FormEvent, useState } from "react";
import { errorMessage } from "../api/client";
import { useCreateBoard } from "../api/hooks";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../api/idempotency";
import { randomId } from "../api/ownEvents";
import { useWorkspaceParams } from "../lib/workspace";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  useToast,
} from "../ui";
import { readDraft, useDraftKey, useStoredDraft } from "./task-pane/drafts";

export interface NewBoardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (board: BoardCreated) => void;
}

export function NewBoardDialog({ open, onOpenChange, onCreated }: NewBoardDialogProps) {
  const [nameDraft, setNameDraft] = useStoredDraft("new-board:name");
  const [keyDraft, setKeyDraft] = useStoredDraft("new-board:key");
  const [, setRequestDraft] = useStoredDraft("new-board:request");
  const requestKey = useDraftKey("new-board:request");
  const name = nameDraft ?? "";
  const key = keyDraft ?? "";
  const setName = (value: string) => {
    setNameDraft(value || null);
    setRequestDraft(null);
  };
  const setKey = (value: string) => {
    setKeyDraft(value || null);
    setRequestDraft(null);
  };
  const [error, setError] = useState<string | null>(null);
  const createBoard = useCreateBoard();
  const navigate = useNavigate();
  const workspace = useWorkspaceParams();
  const { toast } = useToast();

  const reset = () => {
    setNameDraft(null);
    setKeyDraft(null);
    setRequestDraft(null);
    setError(null);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Board name is required.");
      return;
    }

    const trimmedKey = key.trim().toUpperCase();
    if (trimmedKey && !/^[A-Z][A-Z0-9]{1,4}$/.test(trimmedKey)) {
      setError("Key must be 2–5 uppercase letters or digits, starting with a letter.");
      return;
    }

    try {
      let idempotencyKey = readDraft(requestKey);
      if (!idempotencyKey) {
        idempotencyKey = randomId();
        setRequestDraft(idempotencyKey);
      }
      const result = await sendIdempotent(idempotencyKey, setRequestDraft, (key) =>
        createBoard.mutateAsync({
          name: trimmedName,
          ...(trimmedKey ? { key: trimmedKey } : {}),
          idempotencyKey: key,
        }),
      );
      if (!result.ok) {
        setError(
          result.gone ? IDEMPOTENCY_GONE_MESSAGE : errorMessage(result.error, "Could not create board."),
        );
        return;
      }
      const created = result.value;
      toast({ title: `Created board "${created.name}"`, description: `Key: ${created.key}` });
      handleOpenChange(false);
      onCreated?.(created);
      void navigate({ to: "/$workspaceSlug/boards/$boardId", params: { ...workspace, boardId: created.id } });
    } catch (err) {
      setError(errorMessage(err, "Could not create board."));
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New board</DialogTitle>
          <DialogDescription>
            Boards organize tasks into stages. A short key is used for task IDs like{" "}
            <span className="font-mono text-ink">KEY-1</span>.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <label
              htmlFor="new-board-name"
              className="mb-1 block text-xs font-medium text-ink pointer-coarse:text-[length:var(--tb-text-secondary)]"
            >
              Name
            </label>
            <Input
              id="new-board-name"
              data-draft-key="new-board:name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Website, Personal, Home"
              autoFocus
              maxLength={200}
            />
          </div>
          <div>
            <label
              htmlFor="new-board-key"
              className="mb-1 block text-xs font-medium text-ink pointer-coarse:text-[length:var(--tb-text-secondary)]"
            >
              Key <span className="font-normal text-ink-muted">(optional)</span>
            </label>
            <Input
              id="new-board-key"
              data-draft-key="new-board:key"
              value={key}
              onChange={(e) => setKey(e.target.value.toUpperCase())}
              placeholder="e.g. WEB"
              maxLength={5}
              className="font-mono uppercase"
            />
            <p className="mt-1 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
              2–5 letters or digits starting with a letter. Generated automatically if left blank.
            </p>
          </div>
          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => handleOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={createBoard.isPending}>
              Create board
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
