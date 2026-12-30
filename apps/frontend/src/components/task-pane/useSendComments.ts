import type { TaskComment } from "@taskboard/client";
import { useEffect } from "react";
import { errorMessage, isApiError, isHeld, whenReleased } from "../../api/client";
import { useCreateComment } from "../../api/hooks";
import { IDEMPOTENCY_GONE_MESSAGE, sendIdempotent } from "../../api/idempotency";
import { useScope } from "../../lib/workspace";
import { type ToastInput, useToast } from "../../ui";
import {
  changeCommentKey,
  commentFailed,
  commentSent,
  inTurn,
  isSending,
  isTooOld,
  onLeftToOthers,
  onOthersSending,
  settledElsewhere,
  takeAbandoned,
  takeComments,
} from "./commentSends";
import type { Message } from "./drafts";

const CLOSING_MS = 300;
/** How often to look for comments left by other tabs, while there are any on their way. */
const LOOK_MS = 10_000;
const SPREAD_MS = 3000;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Failure = { description: string; isGone: boolean };
export type SendResult =
  | { ok: true; comment: TaskComment }
  | {
      ok: false;
      failure: Failure | null;
      /** Another tab is sending it by now: whether the server got it, once that is known. */
      elsewhere?: Promise<boolean>;
    };

/** Sends the comments of a field and keeps their drafts in step. It goes on when the field is closed. */
export function useSendComments() {
  const { mutateAsync } = useCreateComment();

  const sendOne = async (
    key: string,
    taskId: string,
    { id, text, key: first }: Message,
  ): Promise<SendResult> => {
    let current = first;
    // It is no longer on its way once somebody signed out or lost the workspace.
    while (isSending(key, id)) {
      // Signed out for days: under its old key it could be made twice.
      if (isTooOld(id)) {
        const isBack = commentFailed(key, id);
        return { ok: false, failure: isBack ? { description: "It waited too long.", isGone: false } : null };
      }
      const result = await sendIdempotent(
        current,
        (next) => {
          current = next;
          changeCommentKey(key, id, next);
        },
        (idempotencyKey) => mutateAsync({ taskIdOrKey: taskId, body: text, idempotencyKey }),
      );
      if (result.ok) {
        commentSent(key, id, result.value.id);
        return { ok: true, comment: result.value };
      }
      // The session ended meanwhile. It waits for the same person, like everything else they typed.
      if (isApiError(result.error) && result.error.status === 401 && isHeld()) {
        await whenReleased();
        continue;
      }
      // A page that closes breaks off its requests too, and is gone before this is over. Then the comment
      // stays on its way, for the next page to go on with.
      if (isApiError(result.error) && result.error.status === 0) await wait(CLOSING_MS);
      // Another tab has taken it over, and says how it went.
      if (!commentFailed(key, id)) return { ok: false, failure: null, elsewhere: settledElsewhere(key, id) };
      const description = result.gone
        ? IDEMPOTENCY_GONE_MESSAGE
        : errorMessage(result.error, "The server did not take it.");
      return { ok: false, failure: { description, isGone: result.gone } };
    }
    return { ok: false, failure: null };
  };

  const send = (key: string, taskId: string, message: Message): Promise<SendResult> =>
    inTurn(key, () => sendOne(key, taskId, message));

  return {
    send,
    /** Sends all that is in the field. Empty when there is nothing. */
    sendField: (key: string, taskId: string): Promise<SendResult>[] =>
      takeComments(key).map((message) => send(key, taskId, message)),
  };
}

export const commentFailure = ({ description, isGone }: Failure): ToastInput => ({
  title: "Could not post comment",
  description,
  variant: "danger",
  ...(isGone
    ? {}
    : { group: { key: "failed:comment", title: (count: number) => `Could not post ${count} comments` } }),
});

/** Goes on with comments that were on their way when the page was reloaded or its tab closed. */
export function ResumeComments() {
  const { key: scope } = useScope();
  const { send } = useSendComments();
  const { toast } = useToast();

  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each workspace that opens
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      timer = undefined;
      const { found, later } = takeAbandoned(scope);
      for (const { key, taskId, message } of found) {
        void send(key, taskId, message).then((result) => {
          if (!result.ok && result.failure) toast(commentFailure(result.failure));
        });
      }
      if (later) lookLater();
    };
    // Not all tabs in the same moment, so that one of them takes a comment and the others see it.
    const lookLater = () => {
      timer ??= setTimeout(look, LOOK_MS + Math.random() * SPREAD_MS);
    };
    look();
    const stops = [onLeftToOthers(lookLater), onOthersSending(scope, lookLater)];
    return () => {
      for (const stop of stops) stop();
      clearTimeout(timer);
    };
  }, [scope]);
  return null;
}
