import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { TaskComment } from "@taskboard/client";
import { SendHorizontal } from "lucide-react";
import { type ReactNode, type RefObject, useRef, useState } from "react";
import { errorMessage, isApiError, onAccountChange, onSignOut } from "../../api/client";
import { useBoard, useCreateComment, useDeleteComment, useMe } from "../../api/hooks";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../api/idempotency";
import { randomId } from "../../api/ownEvents";
import { apiOf, scopeOf } from "../../api/scope";
import { cn } from "../../lib/cn";
import { filesToPaste, hasFiles } from "../../lib/files";
import { useOpenTask } from "../../lib/useOpenTask";
import { Button, Kbd, useToast } from "../../ui";
import { describeActor } from "../board/TaskMeta";
import { useTextareaMentions } from "../mentions/useTextareaMentions";
import { commentKey, showPicked, useCommentField } from "../task-pane/commentSends";
import { useAutosize } from "../task-pane/useAutosize";
import { useSendComments } from "../task-pane/useSendComments";

/** The draft is the one of the task pane's comment field, so an answer begun here can be finished there. */
export const draftKey = (taskId: string) => `${taskId}:comment`;

const suggestionKeys = new Map<string, string>();
const suggestionKey = (questionId: string, text: string) => `${questionId}\0${text}`;
const clearSuggestionKeys = () => suggestionKeys.clear();
onSignOut(clearSuggestionKeys);
onAccountChange(clearSuggestionKeys);

const undoFailure = (error: unknown) => !isApiError(error) || error.status === 0 || error.status >= 500;

async function freshComments(qc: QueryClient, taskId: string): Promise<TaskComment[]> {
  const first = await apiOf(qc).comments.list(taskId, { limit: 500, offset: 0 });
  if (first.total <= first.comments.length) return first.comments;
  const latest = await apiOf(qc).comments.list(taskId, {
    limit: 500,
    offset: Math.max(0, first.total - 500),
  });
  return latest.comments;
}

/** Messages of the server may end without a full stop. */
const asSentence = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`);

/** Buttons that send one suggested answer at a tap, above a field. */
export function SuggestedAnswers({
  suggestions,
  disabled = false,
  onPick,
  className,
}: {
  suggestions?: string[] | null;
  disabled?: boolean;
  onPick: (text: string) => void;
  className?: string;
}) {
  if (!suggestions?.length) return null;
  return (
    <div className={cn("flex min-w-0 flex-wrap gap-2", className)}>
      {suggestions.map((text) => (
        <Button
          key={text}
          variant="secondary"
          size="sm"
          disabled={disabled}
          onClick={() => onPick(text)}
          className="h-auto! min-h-6 max-w-full py-1 text-left whitespace-normal break-words leading-4 pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:py-2 pointer-coarse:leading-5"
        >
          {text}
        </Button>
      ))}
    </div>
  );
}

/** Sends a suggested answer as a normal owner comment, with Undo that deletes it and reopens the question. */
export function useSendSuggestedAnswer(taskId: string, questionId?: string) {
  const qc = useQueryClient();
  const createComment = useCreateComment();
  const deleteComment = useDeleteComment();
  const { toast } = useToast();
  const busyRef = useRef(false);
  const [sending, setSending] = useState(false);
  const undoAnswer = async (created: TaskComment) => {
    const undoFailureToast = (error: unknown) =>
      toast({
        title: "Could not undo",
        description: errorMessage(error),
        variant: "danger",
        group: {
          key: "failed:undo-answer",
          title: (count: number) => `Could not undo ${count} answers`,
        },
      });
    let comments: TaskComment[];
    try {
      comments = await freshComments(qc, taskId);
    } catch (error) {
      if (isApiError(error) && error.status === 404) return false;
      if (undoFailure(error)) return "failed";
      undoFailureToast(error);
      return false;
    }
    const index = comments.findIndex((comment) => comment.id === created.id);
    if (index < 0) return false;
    const reply = comments.slice(index + 1).find((comment) => comment.authorLabel?.startsWith("token:"));
    if (reply) {
      const { name } = describeActor(reply.authorLabel ?? "An agent");
      toast({ title: `${name} has already replied, so the answer stays` });
      return false;
    }
    try {
      await deleteComment.mutateAsync(created.id);
    } catch (error) {
      if (isApiError(error) && error.status === 404) return false;
      if (undoFailure(error)) return "failed";
      undoFailureToast(error);
      return false;
    }
  };
  const send = async (
    raw: string,
    opts: { onSend?: () => (() => void) | undefined; onSent?: () => void } = {},
  ) => {
    if (busyRef.current) return;
    const text = raw.trim();
    if (!text) return;
    busyRef.current = true;
    setSending(true);
    const goBack = opts.onSend?.();
    const settle = showPicked(commentKey(scopeOf(qc).key, taskId), text);
    let created: TaskComment | null = null;
    const key = questionId ? suggestionKey(questionId, text) : "";
    const initialKey = (key && suggestionKeys.get(key)) || randomId();
    if (key) suggestionKeys.set(key, initialKey);
    try {
      const result = await sendIdempotent(
        initialKey,
        (next) => {
          if (key) suggestionKeys.set(key, next);
        },
        (idempotencyKey) => createComment.mutateAsync({ taskIdOrKey: taskId, body: text, idempotencyKey }),
      );
      if (!result.ok) {
        goBack?.();
        void qc.invalidateQueries({ queryKey: ["home"] });
        toast({
          title: "Could not send your answer",
          description: result.gone
            ? IDEMPOTENCY_GONE_MESSAGE
            : `${asSentence(errorMessage(result.error, "The server did not take it."))} Tap it again to retry.`,
          variant: "danger",
          ...(result.gone
            ? {}
            : {
                group: {
                  key: "failed:answer",
                  title: (count: number) => `Could not send ${count} answers`,
                },
              }),
        });
        return;
      }
      if (key) suggestionKeys.delete(key);
      const answer = result.value;
      created = answer;
      opts.onSent?.();
      toast({
        title: `Answered "${text}"`,
        undoMessage: "Answer removed",
        action: {
          label: "Undo",
          onClick: () => undoAnswer(answer),
        },
      });
    } finally {
      settle(created?.id ?? null);
      busyRef.current = false;
      setSending(false);
    }
  };
  return { send, sending };
}

/**
 * A one-line field that replies to an agent with a comment; it grows with its text. `onSend` runs before
 * the request and may return how to go back if it fails. The text is a draft until it is sent.
 */
export function AnswerField({
  taskId,
  questionId,
  boardId,
  label,
  placeholder,
  fieldRef,
  autoFocus = false,
  onFocus,
  onSend,
  onSent,
  suggestions,
  action,
  className,
}: {
  taskId: string;
  questionId?: string;
  boardId?: string;
  label: string;
  placeholder: string;
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
  onFocus?: () => void;
  onSend?: () => (() => void) | undefined;
  onSent?: () => void;
  suggestions?: string[] | null;
  action?: ReactNode;
  className?: string;
}) {
  const qc = useQueryClient();
  const { sendField } = useSendComments();
  const { toast } = useToast();
  const { openTask } = useOpenTask();
  const { data: me } = useMe();
  const { data: board } = useBoard(boardId ?? "");
  const field = useCommentField(taskId);
  const isSending = field.sending.length > 0;
  const suggestion = useSendSuggestedAnswer(taskId, questionId);
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const ref = fieldRef ?? ownRef;
  const text = field.text;
  useAutosize(ref, text);
  const mentions = useTextareaMentions({
    ref,
    value: text,
    onChangeValue: field.setText,
    currentBoardId: boardId,
    currentTaskId: taskId,
  });

  const refuseFiles = () => {
    if (board?.archivedAt) {
      toast({ title: "Files can't be added here", description: "The board is archived." });
    } else if (me?.files?.enabled) {
      toast({
        title: "Files can't be added here",
        description: "Open the task and add them to your comment there. Your text comes along.",
        action: { label: "Open", onClick: () => openTask(taskId) },
      });
    } else toast({ title: "Files are turned off on this server" });
  };

  const send = async () => {
    if (suggestion.sending) return;
    const sends = sendField(field.key, taskId);
    if (sends.length === 0) return;
    const goBack = onSend?.();
    const results = await Promise.all(sends);
    // The card stays away while another tab is still sending.
    const others = results.flatMap((result) => (!result.ok && result.elsewhere ? [result.elsewhere] : []));
    const hasFailed = results.some((result) => !result.ok && !result.elsewhere);
    if (!hasFailed && (await Promise.all(others)).every(Boolean)) {
      onSent?.();
      return;
    }
    // The answer is back in the field, above whatever was typed since then.
    goBack?.();
    void qc.invalidateQueries({ queryKey: ["home"] });
    for (const result of results) {
      if (result.ok || !result.failure) continue;
      const { description, isGone } = result.failure;
      toast({
        title: "Could not send your answer",
        description: isGone ? description : `${asSentence(description)} The text is kept.`,
        variant: "danger",
        ...(isGone
          ? {}
          : {
              group: {
                key: "failed:answer",
                title: (count: number) => `Could not send ${count} answers`,
              },
            }),
      });
    }
  };

  return (
    <div className={cn("min-w-0", className)}>
      <SuggestedAnswers
        suggestions={suggestions}
        disabled={suggestion.sending || isSending}
        onPick={(text) => {
          if (isSending || suggestion.sending) return;
          void suggestion.send(text, { onSend, onSent });
        }}
        className="mb-2"
      />
      <div className="flex min-w-0 items-start gap-1">
        <div className="flex min-w-0 flex-1 items-end rounded-[var(--radius-md)] border border-border-strong/80 bg-surface-subtle transition-colors duration-100 hover:border-border-strong focus-within:border-accent focus-within:hover:border-accent">
          <textarea
            ref={ref}
            data-draft-key={draftKey(taskId)}
            rows={1}
            // biome-ignore lint/a11y/noAutofocus: opened by pressing Reply
            autoFocus={autoFocus}
            enterKeyHint="send"
            aria-label={label}
            placeholder={placeholder}
            value={text}
            onFocus={onFocus}
            onChange={(event) => field.setText(event.target.value)}
            onKeyDown={(event) => {
              if (mentions.handleKeyDown(event)) return;
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void send();
              } else if (event.key === "Escape") {
                event.stopPropagation();
                event.currentTarget.blur();
              }
            }}
            onPaste={(event) => {
              if (filesToPaste(event.clipboardData).length === 0) return;
              event.preventDefault();
              refuseFiles();
            }}
            onDragOver={(event) => {
              // Taken only to say why not; the page would refuse it without a word.
              if (hasFiles(event.dataTransfer)) event.preventDefault();
            }}
            onDrop={(event) => {
              if (!hasFiles(event.dataTransfer)) return;
              event.preventDefault();
              refuseFiles();
            }}
            {...mentions.textareaProps}
            className="block max-h-40 min-h-[30px] min-w-0 flex-1 resize-none bg-transparent px-2 py-[5px] text-sm text-ink outline-none [field-sizing:content] placeholder:text-ink-muted pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:py-2.5 pointer-coarse:text-[length:var(--tb-text-input)] pointer-coarse:leading-6"
          />
          {mentions.menu}
          <span
            aria-hidden="true"
            className="flex h-[30px] shrink-0 items-center pr-1.5 pointer-coarse:hidden"
          >
            <Kbd variant="plain">Enter</Kbd>
          </span>
          {text.trim() && (
            <span className="m-1 hidden pointer-coarse:m-0 pointer-coarse:inline-flex">
              <Button
                variant="primary"
                iconOnly
                aria-label="Send"
                onClick={() => void send()}
                className="pointer-coarse:rounded-l-none"
              >
                <SendHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </span>
          )}
        </div>
        {action}
      </div>
    </div>
  );
}
