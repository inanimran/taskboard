import type { Task } from "@taskboard/client";
import { CircleQuestionMark, Paperclip } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { isOpenQuestion, useLatestComments } from "../../api/hooks";
import { cn } from "../../lib/cn";
import { plainText } from "../../lib/plainText";
import { formatKeys } from "../../lib/platform";
import { useCoarsePointer } from "../../lib/useMediaQuery";
import { Button, Kbd, useToast } from "../../ui";
import { describeActor } from "../board/TaskMeta";
import { SuggestedAnswers, useSendSuggestedAnswer } from "../home/AnswerField";
import { useTextareaMentions } from "../mentions/useTextareaMentions";
import { useCommentField } from "./commentSends";
import { useDropTarget, usePaneFiles, usePasteFiles, useUploadsAt } from "./files/paneFiles";
import { UploadRows } from "./files/UploadRow";
import { useKeepCaret } from "./keepCaret";
import { useTaskGone } from "./taskGone";
import { useAutosize } from "./useAutosize";
import { commentFailure, useSendComments } from "./useSendComments";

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
  const { sendField } = useSendComments();
  const gone = useTaskGone();
  const isCoarse = useCoarsePointer();
  const { toast } = useToast();
  const field = useCommentField(task.id);
  const isSending = field.sending.length > 0;
  const [wasSent, setWasSent] = useState(false);
  const { comments } = useLatestComments(task.id);
  const questions = boardArchived ? [] : (comments ?? []).filter(isOpenQuestion);
  const latestQuestion = questions.at(-1);
  const suggestion = useSendSuggestedAnswer(task.id, latestQuestion?.id);
  const askers = [...new Set(questions.map((c) => describeActor(c.authorLabel ?? "An agent").name))];
  const asker = askers.join(" and ");
  const label = asker ? `Answer ${asker}` : "Write a comment";
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);
  const { canAttach, pick } = usePaneFiles();
  const target = useDropTarget();
  const waiting = useUploadsAt("comment");
  const pasteFiles = usePasteFiles("comment");
  useKeepCaret(fieldRef, field.key, field.text);
  const [questionInView, setQuestionInView] = useState(false);
  const latestQuestionId = latestQuestion?.id;
  useAutosize(fieldRef, field.text);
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
    value: field.text,
    onChangeValue: field.setText,
    currentBoardId: task.boardId,
    currentTaskId: task.id,
  });

  const submitNew = async (e?: FormEvent) => {
    e?.preventDefault();
    if (gone || suggestion.sending || waiting.length > 0) return;
    const sends = sendField(field.key, task.id);
    if (sends.length === 0) return;
    setWasSent(false);
    requestAnimationFrame(onPosted);
    const results = await Promise.all(sends);
    for (const result of results) if (!result.ok && result.failure) toast(commentFailure(result.failure));
    setWasSent(results.every(({ ok }) => ok));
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
      data-drop="comment"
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
        disabled={gone || suggestion.sending || isSending}
        onPick={(text) => {
          if (suggestion.sending || isSending) return;
          void suggestion.send(text);
          requestAnimationFrame(onPosted);
        }}
        className="mb-2"
      />
      <div
        className={cn(
          "rounded-[var(--radius-md)] border bg-surface-subtle transition-colors duration-100",
          target === "comment"
            ? "border-dashed border-accent ring-2 ring-accent/30"
            : "border-border-strong/80 focus-within:border-accent hover:border-border-strong focus-within:hover:border-accent",
        )}
      >
        <UploadRows
          list={waiting}
          // Ends in the middle of a row, so it shows that there are more.
          className="tb-scroll-thin max-h-60 overflow-y-auto pointer-coarse:max-h-66 rounded-t-[var(--radius-md)] border-b border-border bg-surface p-2"
        />
        <div className="flex items-end">
          <textarea
            ref={fieldRef}
            data-draft-key={`${task.id}:comment`}
            aria-label={label}
            rows={1}
            placeholder={label}
            value={field.text}
            onChange={(e) => field.setText(e.target.value)}
            onKeyDown={handleComposerKeyDown}
            onPaste={pasteFiles}
            {...mentions.textareaProps}
            className="block max-h-[158px] min-h-[34px] min-w-0 flex-1 resize-none bg-transparent px-3 py-[7px] text-sm text-ink outline-none [field-sizing:content] placeholder:text-ink-muted pointer-coarse:min-h-[var(--tb-control-h)] pointer-coarse:py-2.5 pointer-coarse:text-[length:var(--tb-text-input)] pointer-coarse:leading-6"
          />
          <span className="flex h-[34px] shrink-0 items-center gap-1 pr-1.5 pointer-coarse:h-[var(--tb-control-h)] pointer-coarse:pr-0">
            {canAttach && (
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                aria-label={isCoarse ? "Attach photo or file" : "Attach file"}
                title="Attach file"
                onClick={() => pick("comment")}
              >
                <Paperclip className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            )}
            {field.text.trim() || waiting.length > 0 ? (
              <Button
                type="submit"
                size="sm"
                variant="primary"
                disabled={gone || suggestion.sending || waiting.length > 0}
                title={waiting.length > 0 ? "Waiting for uploads to finish" : formatKeys("mod+enter")}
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
      </div>
      {mentions.menu}
      <p role="status" className="sr-only">
        {isSending || suggestion.sending ? "Sending…" : wasSent ? "Comment sent" : ""}
      </p>
    </form>
  );
}
