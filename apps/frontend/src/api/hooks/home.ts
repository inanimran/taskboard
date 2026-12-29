import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AgentChangesResult,
  HomeQuestion,
  HomeTaskGroups,
  Settings,
  Task,
  TaskQuery,
} from "@taskboard/client";
import { ringOf } from "../../lib/dayRing";
import { noteMotion } from "../../lib/motion";
import { withCachedDefaultStages } from "../defaultStages";
import { queryKeys } from "../keys";
import { agentChangesQuery, homeQuery } from "../queries";
import { apiOf } from "../scope";
import { type CachedTask, findTaskInCaches, invalidateTaskViews, patchTask } from "./taskCaches";
import { beginTaskWrite, endTaskWrite, predictTask, rollBackTaskWrite, type TaskWrite } from "./taskWrites";

/** Done and still due today, for the day ring. Undefined until Home's data is there. */
export function useDayRing() {
  return useQuery({ ...homeQuery, select: selectRing }).data;
}
const selectRing = ({ counts }: HomeTaskGroups) => ringOf(counts.doneToday, counts.today);

const setHome = (qc: QueryClient, update: (home: HomeTaskGroups) => HomeTaskGroups) =>
  qc.setQueryData<HomeTaskGroups>(queryKeys.home(), (home) => home && update(home));

const refreshHome = (qc: QueryClient) => void qc.invalidateQueries({ queryKey: queryKeys.home() });

// ---------------------------------------------------------------------------
// Agent changes
// ---------------------------------------------------------------------------

export function useAgentChanges() {
  return useQuery(agentChangesQuery);
}

/** Marks everything up to `eventId` as seen. Later changes stay, so pass the id of what was shown. */
export function useMarkAgentChangesSeen() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (eventId: string) => apiOf(qc).agentChanges.markSeen({ eventId }),
    onMutate: async (eventId) => {
      await qc.cancelQueries({ queryKey: queryKeys.agentChanges });
      const previous = qc.getQueryData<AgentChangesResult>(queryKeys.agentChanges);
      const marked: Array<{ id: string; agentChanged: boolean | undefined }> = [];
      // Newer changes than the ones shown are only known to the server, which answers right after.
      if (previous?.latestEventId === eventId) {
        qc.setQueryData(queryKeys.agentChanges, { ...previous, entries: [], total: 0, latestEventId: null });
        for (const { task } of previous.entries) {
          marked.push({ id: task.id, agentChanged: findTaskInCaches(qc, task.id)?.agentChanged });
          patchTask(qc, task.id, (t) => ({ ...t, agentChanged: false }));
        }
      }
      return { previous, marked };
    },
    onSuccess: (settings) =>
      qc.setQueryData<Settings>(queryKeys.settings, withCachedDefaultStages(qc, settings)),
    onError: (_error, _eventId, context) => {
      if (context?.previous) qc.setQueryData(queryKeys.agentChanges, context.previous);
      for (const { id, agentChanged } of context?.marked ?? []) {
        patchTask(qc, id, (t) => ({ ...t, agentChanged: agentChanged ?? t.agentChanged }));
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.agentChanges });
      void qc.invalidateQueries({ queryKey: queryKeys.activityUnseen });
    },
  });
}

// ---------------------------------------------------------------------------
// Reminders
// ---------------------------------------------------------------------------

/** "Got it": the reminders leave at once. Rejects after bringing them back if the server refuses. */
export async function confirmReminders(qc: QueryClient, ids: string[]): Promise<void> {
  const now = new Date().toISOString();
  await qc.cancelQueries({ queryKey: queryKeys.home() });
  const before = ids.map((id) => ({ id, seenAt: findTaskInCaches(qc, id)?.reminderSeenAt }));
  for (const id of ids) patchTask(qc, id, (t) => ({ ...t, reminderSeenAt: now }));
  try {
    await apiOf(qc).reminders.confirm(ids);
  } catch (error) {
    for (const { id, seenAt } of before) {
      patchTask(qc, id, (t) => ({ ...t, reminderSeenAt: seenAt ?? null }));
    }
    throw error;
  } finally {
    invalidateTaskViews(qc);
  }
}

// ---------------------------------------------------------------------------
// Assignment notices
// ---------------------------------------------------------------------------

/**
 * "Got it" or opening the task: unseen assignment notices leave Home at once and come back when
 * the server refuses. Every cached copy of the task gets the seen stamp too.
 */
export async function markAssignmentsSeen(qc: QueryClient, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const now = new Date().toISOString();
  await qc.cancelQueries({ queryKey: queryKeys.home() });
  const home = qc.getQueryData<HomeTaskGroups>(queryKeys.home());
  const before = ids.map((id) => {
    const task = findTaskInCaches(qc, id);
    const notice = (home?.assignedToYou ?? []).find((entry) => entry.id === id) ?? null;
    return {
      id,
      seenAt: task?.assignmentSeenAt ?? notice?.assignmentSeenAt ?? null,
      notice,
    };
  });
  for (const id of ids) patchTask(qc, id, (task) => ({ ...task, assignmentSeenAt: now }));
  try {
    await apiOf(qc).assignments.markSeen(ids);
  } catch (error) {
    for (const { id, seenAt, notice } of before) {
      if (notice) {
        setHome(qc, (current) => {
          if ((current.assignedToYou ?? []).some((entry) => entry.id === id)) return current;
          return {
            ...current,
            assignedToYou: [notice, ...(current.assignedToYou ?? [])].slice(0, 20),
            counts: {
              ...current.counts,
              assignedToYou: (current.counts.assignedToYou ?? 0) + 1,
            },
          };
        });
      }
      patchTask(qc, id, (task) => ({ ...task, assignmentSeenAt: seenAt }));
    }
    throw error;
  } finally {
    // The Home request stopped above may have been the one bringing this very task, or the first one.
    refreshHome(qc);
    void qc.invalidateQueries({ queryKey: queryKeys.activityUnseen });
  }
}

// ---------------------------------------------------------------------------
// Questions from agents
// ---------------------------------------------------------------------------

/** Any reply of the owner answers a task's open questions, as on the server. */
export function closeQuestions(qc: QueryClient, taskId: string): void {
  setHome(qc, (home) => ({ ...home, needsYou: home.needsYou.filter((q) => q.task.id !== taskId) }));
  patchTask(qc, taskId, (t) => (t.needsYou ? { ...t, needsYou: false } : t));
  refreshHome(qc);
}

/** Takes a question off Home until the server has answered; returns how to put it back. */
export async function hideQuestion(qc: QueryClient, question: HomeQuestion): Promise<() => void> {
  await qc.cancelQueries({ queryKey: queryKeys.home() });
  const { id } = question.comment;
  setHome(qc, (home) => ({ ...home, needsYou: home.needsYou.filter((q) => q.comment.id !== id) }));
  return () => {
    setHome(qc, (home) =>
      home.needsYou.some((q) => q.comment.id === id)
        ? home
        : {
            ...home,
            needsYou: [...home.needsYou, question].sort((a, b) =>
              b.comment.createdAt.localeCompare(a.comment.createdAt),
            ),
          },
    );
    refreshHome(qc);
  };
}

export function useDismissQuestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (question: HomeQuestion) => {
      const putBack = await hideQuestion(qc, question);
      try {
        await apiOf(qc).comments.dismiss(question.comment.id);
      } catch (error) {
        putBack();
        throw error;
      }
      // An older question on the same task may take its place.
      invalidateTaskViews(qc);
      void qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[2] === "comments" });
    },
  });
}

export function useUndismissQuestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (question: HomeQuestion) => apiOf(qc).comments.undismiss(question.comment.id),
    onSettled: () => {
      invalidateTaskViews(qc);
      void qc.invalidateQueries({ predicate: ({ queryKey }) => queryKey[2] === "comments" });
    },
  });
}

// ---------------------------------------------------------------------------
// Moving many tasks at once
// ---------------------------------------------------------------------------

export type DueMove = { id: string; dueAt: string | null };

/** What a new due date does to a task before the server confirms it. */
const withDue = (task: CachedTask, dueAt: string | null): CachedTask => ({
  ...task,
  dueAt,
  dueHasTime: dueAt?.includes("T") ?? false,
  remindedAt: null,
  reminderSeenAt: null,
  updatedAt: new Date().toISOString(),
});

/**
 * Changes the due dates of many tasks in one go. The server edits one value per batch, so tasks that
 * keep their time go in their own; `undo` takes all of them back, also when a later batch fails.
 */
export function useMoveDueDates() {
  const qc = useQueryClient();
  const write = useMutation({
    mutationFn: ({ run }: { moves: DueMove[]; run: () => Promise<string[]> }) => run(),
    onMutate: ({ moves }) => {
      noteMotion(
        moves.map(({ id }) => id),
        "move",
      );
      return moves.map(({ id, dueAt }) => {
        const started = beginTaskWrite(qc, id);
        if (started.before) predictTask(qc, started, withDue(started.before, dueAt));
        return started;
      });
    },
    onError: (error, _vars, writes) => {
      for (const started of writes ?? []) rollBackTaskWrite(qc, started, error);
    },
    onSettled: (_data, _error, _vars, writes: TaskWrite[] = []) => {
      writes.forEach((started, index) => {
        endTaskWrite(qc, started, index === writes.length - 1);
      });
    },
  });

  const undoBatches = async (batchIds: string[]) => {
    for (const id of [...batchIds].reverse()) await apiOf(qc).tasks.undoBatch(id);
    return [];
  };
  return {
    move: (moves: DueMove[]) =>
      write.mutateAsync({
        moves,
        run: async () => {
          const byDue = new Map<string | null, string[]>();
          for (const { id, dueAt } of moves) byDue.set(dueAt, [...(byDue.get(dueAt) ?? []), id]);
          const batchIds: string[] = [];
          try {
            for (const [dueAt, ids] of byDue) {
              const { batchId } = await apiOf(qc).tasks.bulk({ ids, dueAt });
              if (batchId) batchIds.push(batchId);
            }
          } catch (error) {
            await undoBatches(batchIds).catch(() => undefined);
            throw error;
          }
          return batchIds;
        },
      }),
    undo: (before: Array<Pick<Task, "id" | "dueAt">>, batchIds: string[]) =>
      write.mutateAsync({ moves: before, run: () => undoBatches(batchIds) }),
  };
}

/**
 * The first open task due on or after `from`, for a day and a week without any. Mine or nobody's, like
 * the rest of Home.
 */
export function useNextDatedTask(from: string, enabled: boolean) {
  const query: TaskQuery = { status: "open", dueFrom: from, assigneeId: ["me", "unassigned"], limit: 1 };
  return useQuery({
    queryKey: queryKeys.tasks(query),
    queryFn: ({ client }) => apiOf(client).tasks.list(query),
    enabled,
  }).data?.tasks[0];
}
