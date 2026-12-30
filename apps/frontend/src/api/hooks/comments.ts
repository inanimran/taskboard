import {
  keepPreviousData,
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  type ActivityListQuery,
  type CommentListResult,
  type CommentPageQuery,
  type CommentPatch,
  StaleWriteError,
  type TaskComment,
} from "@taskboard/client";
import { queryKeys } from "../keys";
import { apiOf } from "../scope";
import { closeQuestions } from "./home";
import { invalidateTaskViews } from "./taskCaches";

export function useTaskComments(idOrKey: string | null | undefined, query?: CommentPageQuery) {
  return useQuery({
    queryKey: queryKeys.taskComments(idOrKey ?? "", query),
    queryFn: async ({ client, queryKey }) => {
      const page = await apiOf(client).comments.list(idOrKey as string, query);
      // A deleted task answers with an empty list. Failing instead keeps the comments, and an edit of one, open.
      if (page.total === 0 && client.getQueryData<CommentListResult>(queryKey)?.total) {
        await apiOf(client).tasks.get(idOrKey as string);
      }
      return page;
    },
    enabled: Boolean(idOrKey),
  });
}

/** The most the server sends at once. */
const COMMENTS_MAX = 500;

/** A task's comments, oldest first; only the latest ones when there are too many for one page. */
export function useLatestComments(taskId: string) {
  const first = useTaskComments(taskId, { limit: COMMENTS_MAX, offset: 0 });
  const total = first.data?.total ?? 0;
  const latest = useTaskComments(total > COMMENTS_MAX ? taskId : null, {
    limit: COMMENTS_MAX,
    offset: Math.max(0, total - COMMENTS_MAX),
  });
  return {
    comments: (total > COMMENTS_MAX ? latest : first).data?.comments,
    isComplete: total <= COMMENTS_MAX,
    isError: first.isError,
    refetch: first.refetch,
  };
}

/** Asked by an agent and neither answered nor dismissed. */
export const isOpenQuestion = ({ needsAnswer, answeredAt, dismissedAt }: TaskComment): boolean =>
  needsAnswer && !answeredAt && !dismissedAt;

/** Changes the loaded comment pages, of one task or of all; nothing else shows comments. */
function updateComments(
  qc: QueryClient,
  update: (page: CommentListResult, loaded: number) => CommentListResult,
  taskKeys?: string[],
) {
  qc.setQueriesData<CommentListResult>(
    {
      queryKey: ["task"],
      predicate: ({ queryKey }) =>
        queryKey[2] === "comments" && (!taskKeys || taskKeys.includes(String(queryKey[1]))),
    },
    (page) => page && update(page, page.comments.length),
  );
  void qc.invalidateQueries({ queryKey: queryKeys.activity() });
}

/**
 * Refetches after a failed change: the server may have saved it before the answer got lost, and this
 * tab ignores the event about its own change.
 */
function refetchComments(qc: QueryClient) {
  void qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[2] === "comments" });
  void qc.invalidateQueries({ queryKey: queryKeys.trash() });
  void qc.invalidateQueries({ queryKey: queryKeys.activity() });
}

export function useCreateComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      taskIdOrKey,
      body,
      suggestedAnswers,
      idempotencyKey,
    }: {
      taskIdOrKey: string;
      body: string;
      suggestedAnswers?: string[];
      idempotencyKey?: string;
    }) =>
      apiOf(qc).comments.create(taskIdOrKey, body, {
        ...(suggestedAnswers !== undefined ? { suggestedAnswers } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      }),
    onSuccess: (comment, { taskIdOrKey }) => {
      closeQuestions(qc, comment.taskId);
      let complete = true;
      updateComments(
        qc,
        (page, loaded) => {
          // The live event or a refetch may have brought it before the answer.
          if (page.comments.some(({ id }) => id === comment.id)) return page;
          // Comments run oldest first, so the new one only belongs on a page that reaches the end.
          const reachesEnd = loaded === page.total;
          complete &&= reachesEnd;
          // Any reply of the owner settles the questions before it, as on the server.
          const comments = page.comments.map((c) =>
            isOpenQuestion(c) ? { ...c, answeredAt: comment.createdAt } : c,
          );
          return {
            comments: reachesEnd ? [...comments, comment] : comments,
            total: page.total + 1,
          };
        },
        [comment.taskId, taskIdOrKey],
      );
      if (!complete) refetchComments(qc);
    },
    onError: () => refetchComments(qc),
  });
}

export function useUpdateComment() {
  const qc = useQueryClient();
  const place = (current: TaskComment) =>
    updateComments(qc, (page) => ({
      ...page,
      comments: page.comments.map((c) => (c.id === current.id ? { ...c, ...current } : c)),
    }));
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: CommentPatch }) => apiOf(qc).comments.update(id, patch),
    onSuccess: place,
    onError: (error) => {
      // Refused because the comment changed: show the current one at once, so the editor can ask.
      if (error instanceof StaleWriteError && error.comment) place(error.comment);
      refetchComments(qc);
    },
  });
}

/** Dismisses a question without answering it, or takes that back. Shown at once. */
export function useDismissComment() {
  const qc = useQueryClient();
  const place = (id: string, change: Partial<TaskComment>) =>
    updateComments(qc, (page) => ({
      ...page,
      comments: page.comments.map((c) => (c.id === id ? { ...c, ...change } : c)),
    }));
  return useMutation({
    mutationFn: ({ id, dismissed }: { id: string; dismissed: boolean }) =>
      dismissed ? apiOf(qc).comments.dismiss(id) : apiOf(qc).comments.undismiss(id),
    onMutate: ({ id, dismissed }) => {
      let previous: string | null | undefined;
      for (const [, page] of qc.getQueriesData<CommentListResult>({
        predicate: ({ queryKey }) => queryKey[0] === "task" && queryKey[2] === "comments",
      })) {
        const comment = page?.comments.find((item) => item.id === id);
        if (comment) {
          previous = comment.dismissedAt;
          break;
        }
      }
      place(id, { dismissedAt: dismissed ? new Date().toISOString() : null });
      return { previous };
    },
    onSuccess: (comment) => place(comment.id, comment),
    onError: (_error, { id }, context) => {
      if (context?.previous !== undefined) place(id, { dismissedAt: context.previous });
      refetchComments(qc);
    },
    // Home and the cards show which tasks have an open question.
    onSettled: () => invalidateTaskViews(qc),
  });
}

/** Drops a deleted comment from the caches and refetches what its removal changed. */
export function applyCommentDeleted(qc: QueryClient, id: string): void {
  updateComments(qc, (page) =>
    page.comments.some((c) => c.id === id)
      ? { comments: page.comments.filter((c) => c.id !== id), total: page.total - 1 }
      : page,
  );
  refetchComments(qc);
  invalidateTaskViews(qc);
}

export function useDeleteComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiOf(qc).comments.delete(id),
    onSuccess: (_data, id) => applyCommentDeleted(qc, id),
    onError: () => refetchComments(qc),
  });
}

export function useRestoreComment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiOf(qc).comments.restore(id),
    onSettled: () => {
      refetchComments(qc);
      invalidateTaskViews(qc);
    },
  });
}

export function useActivity(query: ActivityListQuery, enabled = true) {
  return useQuery({
    queryKey: queryKeys.activity(query),
    queryFn: ({ client }) => apiOf(client).activity.list(query),
    enabled: enabled && Boolean(query.taskId || query.boardId),
    // A longer list replaces the shorter one without a gap. Callers remount for another task.
    placeholderData: keepPreviousData,
  });
}
