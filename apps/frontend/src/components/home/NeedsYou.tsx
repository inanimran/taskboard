import { useQueryClient } from "@tanstack/react-query";
import type { HomeQuestion } from "@taskboard/client";
import { Bot } from "lucide-react";
import { useRef, useState } from "react";
import { errorMessage, isApiError } from "../../api/client";
import { hideQuestion, useDismissQuestion, useUndismissQuestion } from "../../api/hooks";
import { cn } from "../../lib/cn";
import type { TimeFormat } from "../../lib/date";
import { plainText } from "../../lib/plainText";
import { useScope } from "../../lib/workspace";
import { Button, useToast } from "../../ui";
import { describeActor } from "../board/TaskMeta";
import { draftKeyIn, readDraft } from "../task-pane/drafts";
import { historyTime } from "../task-pane/history";
import { MarkdownView } from "../task-pane/MarkdownView";
import { AnswerField, draftKey } from "./AnswerField";
import { Collapse } from "./Collapse";
import type { HomeTask } from "./homeDates";
import { usePresence } from "./presence";
import { CARD, DoneMark, SectionHeading } from "./SectionHeading";

const idOf = (question: HomeQuestion) => question.comment.id;
/** Agents' open questions. One is open to answer; the others are a line each. */
export function NeedsYou({
  questions,
  tz,
  timeFormat,
  now,
  appear,
  onOpen,
}: {
  /** Memoised, see `usePresence`. */
  questions: HomeQuestion[];
  tz: string;
  timeFormat: TimeFormat;
  now: Date;
  appear: boolean;
  onOpen: (task: HomeTask) => void;
}) {
  const qc = useQueryClient();
  const scope = useScope();
  const { toast } = useToast();
  const dismiss = useDismissQuestion();
  const undismiss = useUndismissQuestion();
  const present = usePresence(questions, idOf, (question) => question.task.id);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const chosenRef = useRef<string | null>(null);
  const selectionRef = useRef(0);
  const choose = (id: string | null, byUser = false) => {
    if (byUser && chosenRef.current !== id) selectionRef.current += 1;
    chosenRef.current = id;
    setChosenId(id);
  };
  const [focusChosen, setFocusChosen] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const lastOpenRef = useRef<string | null>(null);
  const finishedRef = useRef<string | null>(null);
  if (present.length === 0) return null;

  // One with a begun answer or the first, until another is opened: a new question never closes the one
  // in use.
  const offered = questions.find((q) => readDraft(draftKeyIn(scope, draftKey(q.task.id)))) ?? questions[0];
  const isAsked = (id: string | null | undefined) => questions.some((q) => idOf(q) === id);
  // A finished task takes its open question along, and no other one opens in its place: that would push the
  // page down under the pointer. Undo brings it back open.
  const done = present.find((entry) => entry.done && idOf(entry.item) === lastOpenRef.current);
  if (done) finishedRef.current = idOf(done.item);
  const finished = finishedRef.current;
  const openId = isAsked(chosenId)
    ? chosenId
    : finished
      ? isAsked(finished) && finished
      : offered && idOf(offered);

  // A question on its way out stays as it was.
  const gone = present.find(
    (entry) => (entry.leaving || entry.done) && idOf(entry.item) === lastOpenRef.current,
  );
  const goneId = gone && idOf(gone.item);
  if (!gone) lastOpenRef.current = openId || null;

  const failed = (title: string) => (error: unknown) =>
    toast({
      title,
      description: errorMessage(error),
      variant: "danger",
      group: {
        key: `failed:${title}`,
        title: (count) => (count > 1 ? `${title} (${count})` : title),
      },
    });

  const answer = (question: HomeQuestion) => {
    // On to the next question, or back to the page when this was the last.
    const index = questions.indexOf(question);
    const next = questions[index + 1] ?? questions[index - 1];
    const nextChosen = next ? idOf(next) : null;
    const selectedAt = selectionRef.current;
    setFocusChosen(Boolean(next));
    choose(nextChosen);
    const hidden = hideQuestion(qc, question);
    return () => {
      void hidden.then((putBack) => putBack());
      if (selectionRef.current !== selectedAt || chosenRef.current !== nextChosen) return;
      setFocusChosen(true);
      choose(idOf(question));
    };
  };

  const onDismiss = (question: HomeQuestion) => {
    dismiss.mutateAsync(question).then(
      () =>
        toast({
          title: "Question dismissed",
          undoMessage: "Question is back",
          action: {
            label: "Undo",
            onClick: async () => {
              try {
                await undismiss.mutateAsync(question);
                return true;
              } catch (error) {
                if (isApiError(error) && error.status === 404) return false;
                if (isApiError(error) && (error.status === 0 || error.status >= 500)) return "failed";
                failed("Could not undo")(error);
                return false;
              }
            },
          },
        }),
      failed("Could not dismiss the question"),
    );
  };

  return (
    <Collapse open={present.some((entry) => !entry.leaving)} appear={appear}>
      <section aria-label="Needs you" className="pb-5">
        <SectionHeading title="Needs you" tone="quiet" count={questions.length} />
        <ul className={CARD}>
          {present.map(({ item: question, leaving, done: isDone }, index) => {
            const { task, comment } = question;
            const id = idOf(question);
            const open = id === goneId || (id === openId && !isDone);
            const { name } = describeActor(comment.authorLabel ?? "An agent");
            const title = task.title ?? "Untitled task";
            return (
              <li key={id} data-task-id={task.id} inert={isDone}>
                <Collapse open={!leaving} appear={appear}>
                  <div className={cn(index > 0 && "border-t border-border")}>
                    {open ? (
                      <div className="px-2 pt-2 pb-3">
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex w-4 shrink-0 justify-center text-ink-muted">
                            {isDone ? <DoneMark /> : <Bot className="h-3.5 w-3.5" aria-hidden="true" />}
                          </span>
                          <button
                            type="button"
                            title={title}
                            onClick={() => onOpen(task)}
                            className="min-w-0 cursor-pointer truncate rounded-[var(--radius-sm)] text-sm font-medium text-ink hover:underline hover:underline-offset-2 pointer-coarse:min-h-[var(--tb-hit-sm)] pointer-coarse:text-[length:var(--tb-text-body)]"
                          >
                            {title}
                          </button>
                          <span
                            title={task.boardName}
                            className="ml-auto shrink-0 text-xs text-ink-muted tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]"
                          >
                            {task.identifier}
                          </span>
                          <span className="min-w-14 shrink-0 text-right text-xs text-ink-secondary tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
                            {historyTime(comment.createdAt, tz, now, timeFormat)}
                          </span>
                        </div>
                        <div className="mt-1.5 ml-6">
                          <div className="border-l-2 border-star pl-3">
                            <p className="text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]">
                              {name} asks
                            </p>
                            <MarkdownView
                              value={comment.body}
                              mentions={comment.mentions}
                              sourceTaskId={task.id}
                              className="max-h-60 overflow-y-auto text-sm text-ink pointer-coarse:text-[length:var(--tb-text-body)] [&_:is(p,ul,ol,pre,blockquote)]:my-1.5"
                            />
                          </div>
                          <AnswerField
                            key={id}
                            taskId={task.id}
                            questionId={id}
                            boardId={task.boardId}
                            label={`Answer ${name} on ${title}`}
                            placeholder="Your answer"
                            fieldRef={leaving ? undefined : fieldRef}
                            autoFocus={focusChosen && id === chosenId}
                            onFocus={() => choose(id, true)}
                            onSend={() => answer(question)}
                            suggestions={comment.suggestedAnswers}
                            className="mt-2"
                            action={
                              <Button
                                variant="ghost"
                                onClick={() => onDismiss(question)}
                                className="mt-0.5 -mr-1 px-2 text-xs pointer-coarse:mt-0 pointer-coarse:px-2.5"
                              >
                                Dismiss
                              </Button>
                            }
                          />
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        aria-expanded={false}
                        onClick={() => {
                          setFocusChosen(true);
                          choose(id, true);
                        }}
                        className="flex min-h-9 w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left transition-colors duration-100 hover:bg-surface-hover focus-visible:-outline-offset-2 pointer-coarse:min-h-[var(--tb-row-h)] pointer-coarse:px-3 pointer-coarse:py-2"
                      >
                        <span className="flex w-4 shrink-0 justify-center text-ink-muted">
                          {isDone ? <DoneMark /> : <Bot className="h-3.5 w-3.5" aria-hidden="true" />}
                        </span>
                        <span className="flex min-w-0 flex-1 items-center gap-2 @max-md/home:block">
                          <span className="block min-w-0 max-w-full shrink-0 truncate text-sm font-medium text-ink @md/home:max-w-[60%] pointer-coarse:text-[length:var(--tb-text-body)]">
                            {title}
                          </span>
                          <span className="block min-w-0 truncate text-xs text-ink-secondary pointer-coarse:text-[length:var(--tb-text-secondary)]">
                            {name} asks: “{plainText(comment.body)}”
                          </span>
                        </span>
                        <span className="hidden shrink-0 text-xs text-ink-muted tabular-nums @md/home:inline pointer-coarse:text-[length:var(--tb-text-secondary)]">
                          {task.identifier}
                        </span>
                        <span className="min-w-14 shrink-0 text-right text-xs text-ink-secondary tabular-nums pointer-coarse:text-[length:var(--tb-text-secondary)]">
                          {historyTime(comment.createdAt, tz, now, timeFormat)}
                        </span>
                      </button>
                    )}
                  </div>
                </Collapse>
              </li>
            );
          })}
        </ul>
      </section>
    </Collapse>
  );
}
