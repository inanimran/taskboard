import { describe, expect, it } from "vitest";
import {
  activityUnseenCounts,
  agentQuestionDigests,
  archiveBoard,
  buildAgentPrompt,
  completeTask,
  confirmReminders,
  createBoard,
  createComment,
  createProperty,
  createTask,
  createTestCtx,
  deleteComment,
  deleteTask,
  dismissQuestion,
  fireDueReminders,
  getActivityFeed,
  getTask,
  homeTaskGroups,
  listComments,
  listOpenQuestions,
  listTasks,
  reopenTask,
  restoreTask,
  undoDismissQuestion,
  updateTask,
} from "../index";

describe("missed reminders", () => {
  it("stays unconfirmed until confirmed and clears on completion, due change and trash", () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const events: string[] = [];
    const ctx = createTestCtx({
      tz: "UTC",
      now: () => now,
      onChange: (event) => events.push(`${event.entity}.${event.action}`),
    });
    const board = createBoard(ctx, { name: "Home" });
    const make = (title: string, extra: Record<string, unknown> = {}) =>
      createTask(ctx, {
        boardId: board.id,
        title,
        dueAt: now.toISOString(),
        remindOffset: 0,
        ...extra,
      });

    const confirmed = make("Confirm me");
    expect(fireDueReminders(ctx, now).map((t) => t.id)).toEqual([confirmed.id]);
    expect(homeTaskGroups(ctx, now).reminders.map((t) => t.id)).toEqual([confirmed.id]);
    expect(getTask(ctx, confirmed.id)?.remindedAt).toBe(now.toISOString());
    expect(getTask(ctx, confirmed.id)?.reminderSeenAt).toBeNull();
    expect(confirmReminders(ctx, [confirmed.id])).toEqual([confirmed.id]);
    expect(confirmReminders(ctx, [confirmed.id])).toEqual([]);
    expect(homeTaskGroups(ctx, now).reminders).toEqual([]);
    expect(getTask(ctx, confirmed.id)?.reminderSeenAt).toBe(now.toISOString());
    expect(events).toContain("task.reminder_confirmed");

    const completed = make("Complete me");
    fireDueReminders(ctx, now);
    completeTask(ctx, completed.id, { at: now.toISOString() });
    expect(homeTaskGroups(ctx, now).reminders).toEqual([]);
    reopenTask(ctx, completed.id);
    expect(homeTaskGroups(ctx, now).reminders).toEqual([]);

    const moved = make("Move me");
    fireDueReminders(ctx, now);
    expect(homeTaskGroups(ctx, now).reminders.map((t) => t.id)).toEqual([moved.id]);
    updateTask(ctx, moved.id, { dueAt: "2026-12-22T11:00:00.000Z" });
    expect(homeTaskGroups(ctx, now).reminders).toEqual([]);
    expect(getTask(ctx, moved.id)?.remindedAt).toBeNull();
    now = new Date("2026-12-22T11:00:00.000Z");
    fireDueReminders(ctx, now);
    expect(homeTaskGroups(ctx, now).reminders.map((t) => t.id)).toEqual([moved.id]);
    confirmReminders(ctx, [moved.id]);

    const trashed = make("Trash me");
    fireDueReminders(ctx, now);
    deleteTask(ctx, trashed.id);
    expect(homeTaskGroups(ctx, now).reminders).toEqual([]);
    restoreTask(ctx, trashed.id);
    expect(homeTaskGroups(ctx, now).reminders).toEqual([]);

    const repeating = make("Repeat me", { recurrence: "daily" });
    fireDueReminders(ctx, now);
    const result = completeTask(ctx, repeating.id, { at: now.toISOString() });
    expect(result.spawned?.remindedAt).toBeNull();
    expect(result.spawned?.reminderSeenAt).toBeNull();
  });
});

describe("needs you", () => {
  it("shows a question asked on a completed task everywhere and excludes archived boards", () => {
    const ctx = createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const agent = { ...ctx, actor: "token:helper" };
    const board = createBoard(ctx, { name: "Done questions" });
    const task = createTask(ctx, { boardId: board.id, title: "Finished" });
    completeTask(ctx, task.id);
    const question = createComment(agent, task.id, "Which report?", { needsAnswer: true });

    expect(getTask(ctx, task.id)?.status).toBe("done");
    expect(getTask(ctx, task.id)?.needsYou).toBe(true);
    expect(listOpenQuestions(ctx, [task.id]).map((comment) => comment.id)).toEqual([question.id]);
    expect(listTasks(ctx, { needsYou: true }).tasks.map((item) => item.id)).toContain(task.id);
    expect(homeTaskGroups(ctx).needsYou.map((item) => item.comment.id)).toEqual([question.id]);
    expect(homeTaskGroups(ctx).needsYou[0]?.task.id).toBe(task.id);
    expect(activityUnseenCounts(ctx).questions).toBe(1);

    const archived = createBoard(ctx, { name: "Archived questions" });
    const archivedTask = createTask(ctx, { boardId: archived.id, title: "Archived" });
    createComment(agent, archivedTask.id, "Old question?", { needsAnswer: true });
    archiveBoard(ctx, archived.id, true);

    expect(getTask(ctx, archivedTask.id)?.needsYou).toBe(false);
    expect(listOpenQuestions(ctx).map((comment) => comment.id)).toEqual([question.id]);
    expect(listTasks(ctx, { boardId: archived.id, needsYou: true }).tasks).toEqual([]);
    expect(homeTaskGroups(ctx).needsYou.map((item) => item.comment.id)).toEqual([question.id]);
    expect(activityUnseenCounts(ctx).questions).toBe(1);
  });

  it("opens on a question and closes on owner reply, dismiss, complete, trash and delete", () => {
    const ctx = createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const agent = { ...ctx, actor: "token:helper" };
    const board = createBoard(ctx, { name: "Questions" });
    const task = createTask(ctx, { boardId: board.id, title: "Ask" });

    const q1 = createComment(agent, task.id, "Which colour?", { needsAnswer: true });
    expect(q1.needsAnswer).toBe(true);
    expect(getTask(ctx, task.id)?.needsYou).toBe(true);
    expect(listTasks(ctx, { boardId: board.id, needsYou: true }).tasks.map((t) => t.id)).toEqual([task.id]);
    expect(homeTaskGroups(ctx).needsYou.map((item) => item.comment.id)).toEqual([q1.id]);

    const q2 = createComment(agent, task.id, "And which size?", { needsAnswer: true });
    expect(listOpenQuestions(ctx, [task.id]).map((c) => c.id)).toEqual([q1.id, q2.id]);
    expect(homeTaskGroups(ctx).needsYou).toHaveLength(1);
    expect(homeTaskGroups(ctx).needsYou[0]?.comment.id).toBe(q2.id);

    createComment(ctx, task.id, "Blue, medium.");
    expect(listOpenQuestions(ctx, [task.id])).toEqual([]);
    expect(getTask(ctx, task.id)?.needsYou).toBe(false);
    expect(homeTaskGroups(ctx).needsYou).toEqual([]);
    expect(
      listComments(ctx, task.id)
        .filter((c) => c.needsAnswer)
        .every((c) => c.answeredAt !== null),
    ).toBe(true);

    const q3 = createComment(agent, task.id, "Dismiss me?", { needsAnswer: true });
    dismissQuestion(ctx, q3.id);
    expect(listOpenQuestions(ctx, [task.id])).toEqual([]);
    undoDismissQuestion(ctx, q3.id);
    expect(listOpenQuestions(ctx, [task.id]).map((c) => c.id)).toEqual([q3.id]);

    createComment(agent, task.id, "Complete me?", { needsAnswer: true });
    completeTask(ctx, task.id);
    reopenTask(ctx, task.id);
    expect(listOpenQuestions(ctx, [task.id])).toEqual([]);
    expect(getTask(ctx, task.id)?.needsYou).toBe(false);

    const q4 = createComment(agent, task.id, "Delete me?", { needsAnswer: true });
    deleteComment(ctx, q4.id);
    expect(listOpenQuestions(ctx, [task.id])).toEqual([]);

    createComment(agent, task.id, "Trash me?", { needsAnswer: true });
    deleteTask(ctx, task.id);
    restoreTask(ctx, task.id);
    expect(listOpenQuestions(ctx, [task.id])).toEqual([]);
  });
});

describe("agent answers", () => {
  it("keeps only owner replies after this agent asked, and drops dismissed questions", () => {
    const ctx = createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const agent = { ...ctx, actor: "token:helper" };
    const board = createBoard(ctx, { name: "Answers" });
    const neverAsked = createTask(ctx, { boardId: board.id, title: "Never asked" });
    createComment(ctx, neverAsked.id, "Plain owner comment");
    expect(agentQuestionDigests(agent, [neverAsked.id], agent.actor).get(neverAsked.id)?.answers).toEqual([]);
    expect(listTasks(agent, { answered: true }).tasks.map((task) => task.id)).not.toContain(neverAsked.id);

    const asked = createTask(ctx, { boardId: board.id, title: "Asked" });
    const question = createComment(agent, asked.id, "Which size?", { needsAnswer: true });
    expect(listTasks(agent, { answered: true }).tasks).toEqual([]);
    const reply = createComment(ctx, asked.id, "Medium");
    expect(
      agentQuestionDigests(agent, [asked.id], agent.actor)
        .get(asked.id)
        ?.answers.map((comment) => comment.id),
    ).toEqual([reply.id]);
    expect(listTasks(agent, { answered: true }).tasks.map((task) => task.id)).toEqual([asked.id]);
    createComment(agent, asked.id, "Working on it");
    expect(listTasks(agent, { answered: true }).tasks).toEqual([]);
    expect(question.id).toBeTruthy();

    const dismissed = createTask(ctx, { boardId: board.id, title: "Dismissed" });
    const dismissedQuestion = createComment(agent, dismissed.id, "Maybe?", { needsAnswer: true });
    dismissQuestion(ctx, dismissedQuestion.id);
    createComment(ctx, dismissed.id, "Later");
    expect(agentQuestionDigests(agent, [dismissed.id], agent.actor).get(dismissed.id)?.answers).toEqual([]);
    expect(listTasks(agent, { answered: true }).tasks.map((task) => task.id)).not.toContain(dismissed.id);

    const done = createTask(ctx, { boardId: board.id, title: "Done" });
    createComment(agent, done.id, "Finished?", { needsAnswer: true });
    createComment(ctx, done.id, "Yes");
    completeTask(ctx, done.id);
    expect(listTasks(agent, { answered: true }).tasks.map((task) => task.id)).toEqual([done.id]);
    expect(listTasks(agent, { answered: true, status: "open" }).tasks).toEqual([]);
  });

  it("counts only the agent that asked for each token, and any agent for the owner", () => {
    const ctx = createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const one = { ...ctx, actor: "token:one" };
    const two = { ...ctx, actor: "token:two" };
    const board = createBoard(ctx, { name: "Two agents" });
    const task = createTask(ctx, { boardId: board.id, title: "Shared" });
    createComment(one, task.id, "For me?", { needsAnswer: true });
    const reply = createComment(ctx, task.id, "Here you go");
    expect(
      agentQuestionDigests(one, [task.id], one.actor)
        .get(task.id)
        ?.answers.map((comment) => comment.id),
    ).toEqual([reply.id]);
    expect(agentQuestionDigests(two, [task.id], two.actor).get(task.id)?.answers).toEqual([]);
    expect(listTasks(one, { answered: true }).tasks.map((item) => item.id)).toEqual([task.id]);
    expect(listTasks(two, { answered: true }).tasks).toEqual([]);
    expect(listTasks(ctx, { answered: true }).tasks.map((item) => item.id)).toEqual([task.id]);
  });

  it("ignores an open owner question as a reply and clears answers after the agent comments", () => {
    const ctx = createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const agent = { ...ctx, actor: "token:helper" };
    const board = createBoard(ctx, { name: "Reply rule" });
    const replied = createTask(ctx, { boardId: board.id, title: "Replied" });
    createComment(agent, replied.id, "Which size?", { needsAnswer: true });
    const reply = createComment(ctx, replied.id, "Medium");
    expect(
      agentQuestionDigests(agent, [replied.id], agent.actor)
        .get(replied.id)
        ?.answers.map((comment) => comment.id),
    ).toEqual([reply.id]);
    expect(listTasks(agent, { answered: true }).tasks.map((item) => item.id)).toEqual([replied.id]);
    createComment(agent, replied.id, "Working on it");
    expect(agentQuestionDigests(agent, [replied.id], agent.actor).get(replied.id)?.answers).toEqual([]);
    expect(listTasks(agent, { answered: true }).tasks).toEqual([]);

    const askedBack = createTask(ctx, { boardId: board.id, title: "Asked back" });
    createComment(agent, askedBack.id, "Which colour?", { needsAnswer: true });
    createComment(ctx, askedBack.id, "What size?", { needsAnswer: true });
    expect(agentQuestionDigests(agent, [askedBack.id], agent.actor).get(askedBack.id)?.answers).toEqual([]);
    expect(listTasks(agent, { answered: true }).tasks).toEqual([]);
  });
});

describe("activity feed", () => {
  it("groups one task and actor within a few minutes without splitting across pages", () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = createTestCtx({ actor: "alex", now: () => now });
    const board = createBoard(ctx, { name: "Feed" });
    const third = createTask(ctx, { boardId: board.id, title: "Third" });
    now = new Date(now.getTime() + 10 * 60_000);
    const second = createTask(ctx, { boardId: board.id, title: "Second" });
    now = new Date(now.getTime() + 10 * 60_000);
    const first = createTask(ctx, { boardId: board.id, title: "First" });
    now = new Date(now.getTime() + 10_000);
    updateTask(ctx, first.id, { title: "First edited" });
    now = new Date(now.getTime() + 10_000);
    updateTask(ctx, first.id, { priority: "high" });

    const page1 = getActivityFeed(ctx, { limit: 1 });
    expect(page1.entries).toHaveLength(1);
    expect(page1.entries[0]?.task.id).toBe(first.id);
    expect(page1.entries[0]?.events).toHaveLength(3);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    now = new Date(now.getTime() + 10_000);
    createTask(ctx, { boardId: board.id, title: "Arrived later" });

    const page2 = getActivityFeed(ctx, { limit: 1, cursor: page1.nextCursor ?? undefined });
    expect(page2.entries.map((entry) => entry.task.id)).toEqual([second.id]);
    const page3 = getActivityFeed(ctx, { limit: 1, cursor: page2.nextCursor ?? undefined });
    expect(page3.entries.map((entry) => entry.task.id)).toEqual([third.id]);
    expect(page3.hasMore).toBe(false);
    const seen = [...page1.entries, ...page2.entries, ...page3.entries].flatMap((entry) =>
      entry.events.map((event) => event.id),
    );
    expect(new Set(seen).size).toBe(seen.length);

    createComment(ctx, first.id, "Comment text");
    deleteTask(ctx, second.id);
    const after = getActivityFeed(ctx, { limit: 10 });
    const commentEvent = after.entries
      .flatMap((entry) => entry.events)
      .find((event) => event.action === "task_comment.created");
    expect(commentEvent?.details?.body).toBe("Comment text");
    const deletedEntry = after.entries.find((entry) => entry.task.id === second.id);
    expect(deletedEntry?.task).toMatchObject({ title: "Second", deleted: true });
    expect(after.entries.some((entry) => entry.task.id === first.id)).toBe(true);
  });
});

describe("agent prompt", () => {
  it("builds full and minimal prompt text without the product name", () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = createTestCtx({
      actor: "alex",
      now: () => now,
      baseUrl: "https://tasks.example",
    });
    const board = createBoard(ctx, { name: "Website", key: "WEB" });
    const dependency = createTask(ctx, { boardId: board.id, title: "Contract", status: "done" });
    const openDependency = createTask(ctx, { boardId: board.id, title: "API" });
    createProperty(ctx, board.id, { name: "Effort", type: "number" });
    const longNotes = `${"Long note line. ".repeat(400)}END OF NOTES`;
    const task = createTask(ctx, {
      boardId: board.id,
      title: "Build page",
      notes: longNotes,
      priority: "high",
      dueAt: "2026-12-23T09:00:00.000Z",
      dependsOn: [dependency.id, openDependency.id],
      properties: { Effort: 8 },
    });
    createTask(ctx, { boardId: board.id, title: "Done child", status: "done", parentTaskId: task.id });
    createTask(ctx, { boardId: board.id, title: "Open child", parentTaskId: task.id });
    for (let i = 1; i <= 6; i++) {
      now = new Date(now.getTime() + 1000);
      createComment(ctx, task.id, `Comment ${i}`);
    }

    const full = buildAgentPrompt(ctx, task.identifier);
    expect(full).toContain("Start work on this task.");
    expect(full).toContain(`Task: ${task.identifier} — Build page`);
    expect(full).toContain("Board: Website (WEB)");
    expect(full).toContain("Priority: High");
    expect(full).toContain("Due: 2026-12-23 09:00 UTC");
    expect(full).toContain(longNotes);
    expect(full).toContain("[x] ");
    expect(full).toContain("[ ] ");
    expect(full.indexOf(openDependency.identifier)).toBeLessThan(full.indexOf(dependency.identifier));
    expect(full).toContain("Finish or check open dependencies first");
    expect(full).toContain("- Effort: 8");
    expect(full).not.toContain("Comment 1");
    expect(full).toContain("Comment 6");
    expect(full).toContain("MCP tools");
    expect(full).toContain(`https://tasks.example/boards/${task.boardId}?task=${task.identifier}`);
    expect(full.toLowerCase()).not.toContain("taskboard");

    const minimal = createTask(ctx, { boardId: board.id, title: "Small" });
    const short = buildAgentPrompt(ctx, minimal.identifier);
    expect(short).toContain(`Task: ${minimal.identifier} — Small`);
    expect(short).toContain("How to report back:");
    expect(short).toContain("Task link:");
    for (const section of [
      "Priority:",
      "Due:",
      "Notes:",
      "Subtasks:",
      "Dependencies:",
      "Properties:",
      "Latest comments:",
    ]) {
      expect(short).not.toContain(section);
    }
    expect(short.toLowerCase()).not.toContain("taskboard");
  });

  it("shows comment times in the owner's local time", () => {
    const ctx = createTestCtx({
      actor: "alex",
      tz: "America/New_York",
      now: () => new Date("2026-12-22T10:00:00.000Z"),
    });
    const board = createBoard(ctx, { name: "Local time" });
    const task = createTask(ctx, { boardId: board.id, title: "Timed" });
    createComment(ctx, task.id, "Hello");
    expect(buildAgentPrompt(ctx, task.identifier)).toContain("- alex (2026-12-22 05:00 America/New_York):");
  });
});
