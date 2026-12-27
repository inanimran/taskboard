import type { Task } from "@taskboard/client";
import { CircleQuestionMark } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../api/client";
import { isOpenQuestion, useCreateComment, useLatestComments } from "../../api/hooks";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../api/idempotency";
import { plainText } from "../../lib/plainText";
import { formatKeys } from "../../lib/platform";
import { Button, Kbd, useToast } from "../../ui";
import { describeActor } from "../board/TaskMeta";
import { SuggestedAnswers, useSendSuggestedAnswer } from "../home/AnswerField";
import { useTextareaMentions } from "../mentions/useTextareaMentions";
import { useDraftSender } from "./drafts";
import { useTaskGone } from "./taskGone";
import { useAutosize } from "./useAutosize";

/** The comment field at the bottom of the pane, in reach however long the task is. */
export function CommentComposer({
  task,
  boardArchived = false,
  onPosted,
}: {
  task: Task;
  boardArchived?: boolean;
  onPosted: () => void;
}) {
  const createComment = useCreateComment();
  const gone = useTaskGone();
  const { toast } = useToast();
  const draft = useDraftSender(`${task.id}:comment`);
  const composerDraft = draft.value;
  const setComposerDraft = draft.setValue;
  const { comments } = useLatestComments(task.id);
  const questions = boardArchived ? [] : (comments ?? []).filter(isOpenQuestion);
  const latestQuestion = questions.at(-1);
  const suggestion = useSendSuggestedAnswer(task.id, latestQuestion?.id);
  const askers = [...new Set(questions.map((c) => describeActor(c.authorLabel ?? "An agent").name))];
  const asker = askers.join(" and ");
  const label = asker ? `Answer ${asker}` : "Write a comment";
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const [questionInView, setQuestionInView] = useState(false);
  const latestQuestionId = latestQuestion?.id;
  useAutosize(fieldRef, composerDraft ?? "");
  // The question itself is in History with "Waits for your answer", so do not repeat it above the field
  // while it is on screen. It comes back when it scrolls away.
  useEffect(() => {
    if (!latestQuestionId) {
      setQuestionInView(false);
      return;
    }
    const scroller = formRef.current
      ?.closest("[data-task-pane]")
      ?.querySelector<HTMLElement>("[data-pane-scroll]");
    if (!scroller) {
      setQuestionInView(false);
      return;
    }
    let target: HTMLElement | null = null;
    let observer: IntersectionObserver | null = null;
    const find = () =>
      scroller.querySelector<HTMLElement>(`[data-comment-id="${CSS.escape(latestQuestionId)}"]`);
    const watch = () => {
      const next = find();
      if (next === target && observer) return;
      observer?.disconnect();
      target = next;
      if (!target) {
        setQuestionInView(false);
        return;
      }
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries.find((item) => item.target === target);
          if (entry) setQuestionInView(entry.isIntersecting);
        },
        { root: scroller, threshold: 0 },
      );
      observer.observe(target);
    };
    watch();
    const mutation = new MutationObserver(watch);
    mutation.observe(scroller, { childList: true, subtree: true });
    return () => {
      observer?.disconnect();
      mutation.disconnect();
    };
  }, [latestQuestionId]);
  const mentions = useTextareaMentions({
    ref: fieldRef,
    value: composerDraft ?? "",
    onChangeValue: (next) => setComposerDraft(next || null),
    currentBoardId: task.boardId,
    currentTaskId: task.id,
  });

  const submitNew = async (e?: FormEvent) => {
    e?.preventDefault();
    const body = (composerDraft ?? "").trim();
    if (!body || gone || createComment.isPending || draft.sending || suggestion.sending) return;
    const idempotencyKey = draft.beginSend(body);
    if (!idempotencyKey) return;
    const result = await sendIdempotent(idempotencyKey, draft.changeSendKey, (key) =>
      createComment.mutateAsync({ taskIdOrKey: task.id, body, idempotencyKey: key }),
    );
    if (result.ok) {
      draft.succeedSend(body);
      requestAnimationFrame(onPosted);
      return;
    }
    // Whatever was typed since then stays, below the comment that failed.
    draft.failSend(body);
    toast({
      title: "Could not post comment",
      description: result.gone
        ? IDEMPOTENCY_GONE_MESSAGE
        : errorMessage(result.error, "Failed to save comment."),
      variant: "danger",
      ...(result.gone
        ? {}
        : {
            group: {
              key: "failed:comment",
              title: (count: number) => `Could not post ${count} comments`,
            },
          }),
    });
  };

  const handleComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentions.handleKeyDown(e)) return;
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void submitNew();
    } else if (e.key === "Escape") {
      e.stopPropagation();
      e.currentTarget.blur();
    }
  };

  return (
    <form
      ref={formRef}
      onSubmit={submitNew}
      aria-label="New comment"
      className="shrink-0 border-t border-border px-5 pt-2 pb-[max(16px,env(safe-area-inset-bottom))] pointer-coarse:pr-[max(16px,env(safe-area-inset-right))] pointer-coarse:pl-[max(16px,env(safe-area-inset-left))]"
    >
      {asker && !questionInView && (
        <p className="mb-1.5 flex gap-1 text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
          <CircleQuestionMark className="mt-0.5 h-3 w-3 shrink-0 text-warning" aria-hidden="true" />
          <span className="line-clamp-2 min-w-0 break-words" title={plainText(questions.at(-1)?.body ?? "")}>
            <span className="font-medium text-ink">{asker}</span>{" "}
            {questions.length === 1 ? "asks" : `asked ${questions.length} questions, the latest`}:{" "}
            {plainText(questions.at(-1)?.body ?? "")}
          </span>
        </p>
      )}
      <SuggestedAnswers
        suggestions={latestQuestion?.suggestedAnswers}
        disabled={gone || suggestion.sending || draft.sending || createComment.isPending}
        onPick={(text) => {
          if (suggestion.sending || draft.sending || createComment.isPending) return;
          void suggestion.send(text, { onSent: () => requestAnimationFrame(onPosted) });
        }}
        className="mb-2"
      />
      <div className="flex items-end rounded-[var(--radius-md)] border border-border-strong/80 bg-surface-subtle transition-colors duration-100 focus-within:border-accent hover:border-border-strong focus-within:hover:border-accent">
        <textarea
          ref={fieldRef}
          data-draft-key={`${task.id}:comment`}
          aria-label={label}
          rows={1}
          placeholder={label}
          value={composerDraft ?? ""}
          onChange={(e) => setComposerDraft(e.target.value || null)}
          onKeyDown={handleComposerKeyDown}
          {...mentions.textareaProps}
          className="block max-h-[158px] min-h-[34px] min-w-0 flex-1 resize-none bg-transparent px-3 py-[7px] text-sm text-ink outline-none [field-sizing:content] placeholder:text-ink-muted pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:py-2.5 pointer-coarse:text-[length:var(--tb-text-input)] pointer-coarse:leading-6"
        />
        <span className="flex h-[34px] shrink-0 items-center gap-1 pr-1.5 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:pr-0">
          {(composerDraft ?? "").trim() || createComment.isPending ? (
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={gone}
              title={formatKeys("mod+enter")}
              loading={createComment.isPending}
              className="pointer-coarse:rounded-l-none"
            >
              {asker ? "Answer" : "Comment"}
            </Button>
          ) : (
            <Kbd variant="plain" className="pr-1.5 pointer-coarse:hidden">
              mod+enter
            </Kbd>
          )}
        </span>
      </div>
      {mentions.menu}
    </form>
  );
}
