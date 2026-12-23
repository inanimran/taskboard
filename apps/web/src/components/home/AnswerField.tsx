import { useQueryClient } from "@tanstack/react-query";
import { SendHorizontal } from "lucide-react";
import { type RefObject, useRef } from "react";
import { errorMessage } from "../../api/client";
import { useCreateComment } from "../../api/hooks";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../api/idempotency";
import { cn } from "../../lib/cn";
import { Button, Kbd, useToast } from "../../ui";
import { useTextareaMentions } from "../mentions/useTextareaMentions";
import { useDraftSender } from "../task-pane/drafts";
import { useAutosize } from "../task-pane/useAutosize";

/** The draft is the one of the task pane's comment field, so an answer begun here can be finished there. */
export const draftKey = (taskId: string) => `${taskId}:comment`;

/**
 * A one-line field that replies to an agent with a comment; it grows with its text. `onSend` runs before
 * the request and may return how to go back if it fails. The text is a draft until it is sent.
 */
export function AnswerField({
  taskId,
  boardId,
  label,
  placeholder,
  fieldRef,
  autoFocus = false,
  onFocus,
  onSend,
  onSent,
  className,
}: {
  taskId: string;
  boardId?: string;
  label: string;
  placeholder: string;
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
  autoFocus?: boolean;
  onFocus?: () => void;
  onSend?: () => (() => void) | undefined;
  onSent?: () => void;
  className?: string;
}) {
  const qc = useQueryClient();
  const createComment = useCreateComment();
  const { toast } = useToast();
  const draft = useDraftSender(draftKey(taskId));
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const ref = fieldRef ?? ownRef;
  const text = draft.value ?? "";
  useAutosize(ref, text);
  const mentions = useTextareaMentions({
    ref,
    value: text,
    onChangeValue: (next) => draft.setValue(next || null),
    currentBoardId: boardId,
    currentTaskId: taskId,
  });

  const send = async () => {
    const body = text.trim();
    if (!body || draft.sending) return;
    const idempotencyKey = draft.beginSend(body);
    if (!idempotencyKey) return;
    const goBack = onSend?.();
    const result = await sendIdempotent(idempotencyKey, draft.changeSendKey, (key) =>
      createComment.mutateAsync({ taskIdOrKey: taskId, body, idempotencyKey: key }),
    );
    if (result.ok) {
      draft.succeedSend(body);
      onSent?.();
      return;
    }
    // Whatever was typed since then stays, below the answer that failed.
    draft.failSend(body);
    goBack?.();
    void qc.invalidateQueries({ queryKey: ["home"] });
    toast({
      title: "Could not send your answer",
      description: result.gone
        ? IDEMPOTENCY_GONE_MESSAGE
        : `${errorMessage(result.error, "The server did not take it.")} The text is kept.`,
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
  };

  return (
    <div
      className={cn(
        "flex min-w-0 items-end rounded-[var(--radius-md)] border border-border-strong/80 bg-surface-subtle transition-colors duration-100 hover:border-border-strong focus-within:border-accent focus-within:hover:border-accent",
        className,
      )}
    >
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
        onChange={(event) => draft.setValue(event.target.value || null)}
        onKeyDown={(event) => {
          if (mentions.handleKeyDown(event)) return;
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (!draft.sending) void send();
          } else if (event.key === "Escape") {
            event.stopPropagation();
            event.currentTarget.blur();
          }
        }}
        {...mentions.textareaProps}
        className="block max-h-40 min-h-[30px] min-w-0 flex-1 resize-none bg-transparent px-2 py-[5px] text-sm text-ink outline-none [field-sizing:content] placeholder:text-ink-muted pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:px-3 pointer-coarse:py-2.5 pointer-coarse:text-[length:var(--tb-text-input)] pointer-coarse:leading-6"
      />
      {mentions.menu}
      <span aria-hidden="true" className="flex h-[30px] shrink-0 items-center pr-1.5 pointer-coarse:hidden">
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
  );
}
