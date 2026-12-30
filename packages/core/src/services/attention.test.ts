import * as schema from "@taskboard/database/schema";
import { eq } from "drizzle-orm";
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
  deleteComment,
  deleteTask,
  dismissQuestion,
  fireDueReminders,
  getActivityFeed,
  getTask,
  homeTaskGroups,
  listActivity,
  listComments,
  listMentionedIn,
  listOpenQuestions,
  listTasks,
  reopenTask,
  restoreTask,
  undoDismissQuestion,
  updateTask,
} from "../index";
import { createTestCtx, testDb } from "../testing";

describe("missed reminders", () => {
  it("stays unconfirmed until confirmed and clears on completion, due change and trash", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const events: string[] = [];
    const ctx = await createTestCtx({
      tz: "UTC",
      now: () => now,
      onChange: (event) => events.push(`${event.entity}.${event.action}`),
    });
    const board = await createBoard(ctx, { name: "Home" });
    const make = async (title: string, extra: Record<string, unknown> = {}) =>
      await createTask(ctx, {
        boardId: board.id,
        title,
        dueAt: now.toISOString(),
        remindOffset: 0,
        ...extra,
      });

    const confirmed = await make("Confirm me");
    expect((await fireDueReminders(ctx, now)).map((item) => item.task.id)).toEqual([confirmed.id]);
    expect((await homeTaskGroups(ctx, now)).reminders.map((t) => t.id)).toEqual([confirmed.id]);
    expect((await getTask(ctx, confirmed.id))?.remindedAt).toBe(now.toISOString());
    expect((await getTask(ctx, confirmed.id))?.reminderSeenAt).toBeNull();
    expect(await confirmReminders(ctx, [confirmed.id])).toEqual([confirmed.id]);
    expect(await confirmReminders(ctx, [confirmed.id])).toEqual([]);
    expect((await homeTaskGroups(ctx, now)).reminders).toEqual([]);
    expect((await getTask(ctx, confirmed.id))?.reminderSeenAt).toBe(now.toISOString());
    expect(events).toContain("task.reminder_confirmed");

    const completed = await make("Complete me");
    await fireDueReminders(ctx, now);
    await completeTask(ctx, completed.id, { at: now.toISOString() });
    expect((await homeTaskGroups(ctx, now)).reminders).toEqual([]);
    await reopenTask(ctx, completed.id);
    expect((await homeTaskGroups(ctx, now)).reminders).toEqual([]);

    const moved = await make("Move me");
    await fireDueReminders(ctx, now);
    expect((await homeTaskGroups(ctx, now)).reminders.map((t) => t.id)).toEqual([moved.id]);
    await updateTask(ctx, moved.id, { dueAt: "2026-12-22T11:00:00.000Z" });
    expect((await homeTaskGroups(ctx, now)).reminders).toEqual([]);
    expect((await getTask(ctx, moved.id))?.remindedAt).toBeNull();
    now = new Date("2026-12-22T11:00:00.000Z");
    await fireDueReminders(ctx, now);
    expect((await homeTaskGroups(ctx, now)).reminders.map((t) => t.id)).toEqual([moved.id]);
    await confirmReminders(ctx, [moved.id]);

    const trashed = await make("Trash me");
    await fireDueReminders(ctx, now);
    await deleteTask(ctx, trashed.id);
    expect((await homeTaskGroups(ctx, now)).reminders).toEqual([]);
    await restoreTask(ctx, trashed.id);
    expect((await homeTaskGroups(ctx, now)).reminders).toEqual([]);

    const repeating = await make("Repeat me", { recurrence: "daily" });
    await fireDueReminders(ctx, now);
    const result = await completeTask(ctx, repeating.id, { at: now.toISOString() });
    expect(result.spawned?.remindedAt).toBeNull();
    expect(result.spawned?.reminderSeenAt).toBeNull();
  });
});

describe("needs you", () => {
  it("shows a question asked on a completed task everywhere and excludes archived boards", async () => {
    const ctx = await createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const agent = { ...ctx, actor: "token:helper" };
    const board = await createBoard(ctx, { name: "Done questions" });
    const task = await createTask(ctx, { boardId: board.id, title: "Finished" });
    await completeTask(ctx, task.id);
    const question = await createComment(agent, task.id, "Which report?", { needsAnswer: true });

    expect((await getTask(ctx, task.id))?.status).toBe("done");
    expect((await getTask(ctx, task.id))?.needsYou).toBe(true);
    expect((await listOpenQuestions(ctx, [task.id])).map((comment) => comment.id)).toEqual([question.id]);
    expect((await listTasks(ctx, { needsYou: true })).tasks.map((item) => item.id)).toContain(task.id);
    expect((await homeTaskGroups(ctx)).needsYou.map((item) => item.comment.id)).toEqual([question.id]);
    expect((await homeTaskGroups(ctx)).needsYou[0]?.task.id).toBe(task.id);
    expect((await activityUnseenCounts(ctx)).questions).toBe(1);

    const archived = await createBoard(ctx, { name: "Archived questions" });
    const archivedTask = await createTask(ctx, { boardId: archived.id, title: "Archived" });
    await createComment(agent, archivedTask.id, "Old question?", { needsAnswer: true });
    await archiveBoard(ctx, archived.id, true);

    expect((await getTask(ctx, archivedTask.id))?.needsYou).toBe(false);
    expect((await listOpenQuestions(ctx)).map((comment) => comment.id)).toEqual([question.id]);
    expect((await listTasks(ctx, { boardId: archived.id, needsYou: true })).tasks).toEqual([]);
    expect((await homeTaskGroups(ctx)).needsYou.map((item) => item.comment.id)).toEqual([question.id]);
    expect((await activityUnseenCounts(ctx)).questions).toBe(1);
  });

  it("opens on a question and closes on owner reply, dismiss, complete, trash and delete", async () => {
    const ctx = await createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const agent = { ...ctx, actor: "token:helper" };
    const board = await createBoard(ctx, { name: "Questions" });
    const task = await createTask(ctx, { boardId: board.id, title: "Ask" });

    const q1 = await createComment(agent, task.id, "Which colour?", { needsAnswer: true });
    expect(q1.needsAnswer).toBe(true);
    expect((await getTask(ctx, task.id))?.needsYou).toBe(true);
    expect((await listTasks(ctx, { boardId: board.id, needsYou: true })).tasks.map((t) => t.id)).toEqual([
      task.id,
    ]);
    expect((await homeTaskGroups(ctx)).needsYou.map((item) => item.comment.id)).toEqual([q1.id]);

    const q2 = await createComment(agent, task.id, "And which size?", { needsAnswer: true });
    expect((await listOpenQuestions(ctx, [task.id])).map((c) => c.id)).toEqual([q1.id, q2.id]);
    expect((await homeTaskGroups(ctx)).needsYou).toHaveLength(1);
    expect((await homeTaskGroups(ctx)).needsYou[0]?.comment.id).toBe(q2.id);

    await createComment(ctx, task.id, "Blue, medium.");
    expect(await listOpenQuestions(ctx, [task.id])).toEqual([]);
    expect((await getTask(ctx, task.id))?.needsYou).toBe(false);
    expect((await homeTaskGroups(ctx)).needsYou).toEqual([]);
    expect(
      (await listComments(ctx, task.id)).filter((c) => c.needsAnswer).every((c) => c.answeredAt !== null),
    ).toBe(true);

    const q3 = await createComment(agent, task.id, "Dismiss me?", { needsAnswer: true });
    await dismissQuestion(ctx, q3.id);
    expect(await listOpenQuestions(ctx, [task.id])).toEqual([]);
    await undoDismissQuestion(ctx, q3.id);
    expect((await listOpenQuestions(ctx, [task.id])).map((c) => c.id)).toEqual([q3.id]);

    await createComment(agent, task.id, "Complete me?", { needsAnswer: true });
    await completeTask(ctx, task.id);
    await reopenTask(ctx, task.id);
    expect(await listOpenQuestions(ctx, [task.id])).toEqual([]);
    expect((await getTask(ctx, task.id))?.needsYou).toBe(false);

    const q4 = await createComment(agent, task.id, "Delete me?", { needsAnswer: true });
    await deleteComment(ctx, q4.id);
    expect(await listOpenQuestions(ctx, [task.id])).toEqual([]);

    await createComment(agent, task.id, "Trash me?", { needsAnswer: true });
    await deleteTask(ctx, task.id);
    await restoreTask(ctx, task.id);
    expect(await listOpenQuestions(ctx, [task.id])).toEqual([]);
  });
});

describe("agent answers", () => {
  it("keeps only owner replies after this agent asked, and drops dismissed questions", async () => {
    const ctx = await createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const agent = { ...ctx, actor: "token:helper" };
    const board = await createBoard(ctx, { name: "Answers" });
    const neverAsked = await createTask(ctx, { boardId: board.id, title: "Never asked" });
    await createComment(ctx, neverAsked.id, "Plain owner comment");
    expect(
      (await agentQuestionDigests(agent, [neverAsked.id], agent.actor, agent.userId)).get(neverAsked.id)
        ?.answers,
    ).toEqual([]);
    expect((await listTasks(agent, { answered: true })).tasks.map((task) => task.id)).not.toContain(
      neverAsked.id,
    );

    const asked = await createTask(ctx, { boardId: board.id, title: "Asked" });
    const question = await createComment(agent, asked.id, "Which size?", { needsAnswer: true });
    expect((await listTasks(agent, { answered: true })).tasks).toEqual([]);
    const reply = await createComment(ctx, asked.id, "Medium");
    expect(
      (await agentQuestionDigests(agent, [asked.id], agent.actor, agent.userId))
        .get(asked.id)
        ?.answers.map((comment) => comment.id),
    ).toEqual([reply.id]);
    expect((await listTasks(agent, { answered: true })).tasks.map((task) => task.id)).toEqual([asked.id]);
    await createComment(agent, asked.id, "Working on it");
    expect((await listTasks(agent, { answered: true })).tasks).toEqual([]);
    expect(question.id).toBeTruthy();

    const dismissed = await createTask(ctx, { boardId: board.id, title: "Dismissed" });
    const dismissedQuestion = await createComment(agent, dismissed.id, "Maybe?", { needsAnswer: true });
    await dismissQuestion(ctx, dismissedQuestion.id);
    await createComment(ctx, dismissed.id, "Later");
    expect(
      (await agentQuestionDigests(agent, [dismissed.id], agent.actor, agent.userId)).get(dismissed.id)
        ?.answers,
    ).toEqual([]);
    expect((await listTasks(agent, { answered: true })).tasks.map((task) => task.id)).not.toContain(
      dismissed.id,
    );

    const done = await createTask(ctx, { boardId: board.id, title: "Done" });
    await createComment(agent, done.id, "Finished?", { needsAnswer: true });
    await createComment(ctx, done.id, "Yes");
    await completeTask(ctx, done.id);
    expect((await listTasks(agent, { answered: true })).tasks.map((task) => task.id)).toEqual([done.id]);
    expect((await listTasks(agent, { answered: true, status: "open" })).tasks).toEqual([]);
  });

  it("counts only the agent that asked for each token, and any agent for the owner", async () => {
    const ctx = await createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const one = { ...ctx, actor: "token:one" };
    const two = { ...ctx, actor: "token:two" };
    const board = await createBoard(ctx, { name: "Two agents" });
    const task = await createTask(ctx, { boardId: board.id, title: "Shared" });
    await createComment(one, task.id, "For me?", { needsAnswer: true });
    const reply = await createComment(ctx, task.id, "Here you go");
    expect(
      (await agentQuestionDigests(one, [task.id], one.actor, one.userId))
        .get(task.id)
        ?.answers.map((comment) => comment.id),
    ).toEqual([reply.id]);
    expect((await agentQuestionDigests(two, [task.id], two.actor, two.userId)).get(task.id)?.answers).toEqual(
      [],
    );
    expect((await listTasks(one, { answered: true })).tasks.map((item) => item.id)).toEqual([task.id]);
    expect((await listTasks(two, { answered: true })).tasks).toEqual([]);
    expect((await listTasks(ctx, { answered: true })).tasks.map((item) => item.id)).toEqual([task.id]);
  });

  it("does not let another account's same-named agent retract the answer", async () => {
    const alex = await createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const blair = await createTestCtx({
      db: testDb(alex),
      actor: "blair",
      now: () => new Date("2026-12-22T10:00:00.000Z"),
    });
    const agentAlex = { ...alex, actor: "token:helper" };
    const agentBlair = { ...blair, actor: "token:helper" };
    const board = await createBoard(alex, { name: "Same named agents" });
    const task = await createTask(alex, { boardId: board.id, title: "Shared" });
    await createComment(agentAlex, task.id, "Which one?", { needsAnswer: true });
    const reply = await createComment(alex, task.id, "The blue one");
    await createComment(agentBlair, task.id, "Same-named agent elsewhere");

    const digest = (await agentQuestionDigests(agentAlex, [task.id], agentAlex.actor, agentAlex.userId)).get(
      task.id,
    );
    expect(digest?.answers.map((comment) => comment.id)).toEqual([reply.id]);
    expect(
      (await listTasks(agentAlex, { boardId: board.id, answered: true })).tasks.map((item) => item.id),
    ).toEqual([task.id]);
  });

  it("ignores an open owner question as a reply and clears answers after the agent comments", async () => {
    const ctx = await createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const agent = { ...ctx, actor: "token:helper" };
    const board = await createBoard(ctx, { name: "Reply rule" });
    const replied = await createTask(ctx, { boardId: board.id, title: "Replied" });
    await createComment(agent, replied.id, "Which size?", { needsAnswer: true });
    const reply = await createComment(ctx, replied.id, "Medium");
    expect(
      (await agentQuestionDigests(agent, [replied.id], agent.actor, agent.userId))
        .get(replied.id)
        ?.answers.map((comment) => comment.id),
    ).toEqual([reply.id]);
    expect((await listTasks(agent, { answered: true })).tasks.map((item) => item.id)).toEqual([replied.id]);
    await createComment(agent, replied.id, "Working on it");
    expect(
      (await agentQuestionDigests(agent, [replied.id], agent.actor, agent.userId)).get(replied.id)?.answers,
    ).toEqual([]);
    expect((await listTasks(agent, { answered: true })).tasks).toEqual([]);

    const askedBack = await createTask(ctx, { boardId: board.id, title: "Asked back" });
    await createComment(agent, askedBack.id, "Which colour?", { needsAnswer: true });
    await createComment(ctx, askedBack.id, "What size?", { needsAnswer: true });
    expect(
      (await agentQuestionDigests(agent, [askedBack.id], agent.actor, agent.userId)).get(askedBack.id)
        ?.answers,
    ).toEqual([]);
    expect((await listTasks(agent, { answered: true })).tasks).toEqual([]);
  });
});

describe("activity feed", () => {
  it("groups one task and actor within a few minutes without splitting across pages", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = await createTestCtx({ actor: "alex", now: () => now });
    const board = await createBoard(ctx, { name: "Feed" });
    const third = await createTask(ctx, { boardId: board.id, title: "Third" });
    now = new Date(now.getTime() + 10 * 60_000);
    const second = await createTask(ctx, { boardId: board.id, title: "Second" });
    now = new Date(now.getTime() + 10 * 60_000);
    const first = await createTask(ctx, { boardId: board.id, title: "First" });
    now = new Date(now.getTime() + 10_000);
    await updateTask(ctx, first.id, { title: "First edited" });
    now = new Date(now.getTime() + 10_000);
    await updateTask(ctx, first.id, { priority: "high" });

    const page1 = await getActivityFeed(ctx, { limit: 1 });
    expect(page1.entries).toHaveLength(1);
    expect(page1.entries[0]?.task.id).toBe(first.id);
    expect(page1.entries[0]?.events).toHaveLength(3);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).toBeTruthy();

    now = new Date(now.getTime() + 10_000);
    await createTask(ctx, { boardId: board.id, title: "Arrived later" });

    const page2 = await getActivityFeed(ctx, { limit: 1, cursor: page1.nextCursor ?? undefined });
    expect(page2.entries.map((entry) => entry.task.id)).toEqual([second.id]);
    const page3 = await getActivityFeed(ctx, { limit: 1, cursor: page2.nextCursor ?? undefined });
    expect(page3.entries.map((entry) => entry.task.id)).toEqual([third.id]);
    expect(page3.hasMore).toBe(false);
    const seen = [...page1.entries, ...page2.entries, ...page3.entries].flatMap((entry) =>
      entry.events.map((event) => event.id),
    );
    expect(new Set(seen).size).toBe(seen.length);

    await createComment(ctx, first.id, "Comment text");
    await deleteTask(ctx, second.id);
    const after = await getActivityFeed(ctx, { limit: 10 });
    const commentEvent = after.entries
      .flatMap((entry) => entry.events)
      .find((event) => event.action === "task_comment.created");
    expect(commentEvent?.details?.body).toBe("Comment text");
    const deletedEntry = after.entries.find((entry) => entry.task.id === second.id);
    expect(deletedEntry?.task).toMatchObject({ title: "Second", deleted: true });
    expect(after.entries.some((entry) => entry.task.id === first.id)).toBe(true);
  });
});

describe("activity feed accounts", () => {
  it("keeps two people's entries and same-named agents apart, and filters me to the caller", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alex = await createTestCtx({ actor: "alex", now: () => now });
    const blair = await createTestCtx({ db: testDb(alex), actor: "blair", now: () => now });
    const board = await createBoard(alex, { name: "Feed people" });
    const task = await createTask(alex, { boardId: board.id, title: "Shared" });
    now = new Date(now.getTime() + 10_000);
    await updateTask(alex, task.id, { title: "Alex title" });
    now = new Date(now.getTime() + 10_000);
    await updateTask(blair, task.id, { title: "Blair title" });

    const agentAlex = { ...alex, actor: "token:helper" };
    const agentBlair = { ...blair, actor: "token:helper" };
    now = new Date(now.getTime() + 10_000);
    await updateTask(agentAlex, task.id, { priority: "high" });
    now = new Date(now.getTime() + 10_000);
    await updateTask(agentBlair, task.id, { priority: "low" });

    const feed = await getActivityFeed(alex, { limit: 20 });
    for (const entry of feed.entries) {
      expect(new Set(entry.events.map((event) => event.userId)).size).toBe(1);
      expect(entry.userId).toBe(entry.events[0]?.userId);
    }
    const agentEntries = feed.entries.filter((entry) => entry.actor === "token:helper");
    expect(new Set(agentEntries.map((entry) => entry.userId))).toEqual(new Set([alex.userId, blair.userId]));
    const blairUpdateEvent = feed.entries
      .flatMap((entry) => entry.events)
      .find((event) => event.actor === "blair" && event.action === "task.updated");
    expect(blairUpdateEvent?.userId).toBe(blair.userId);

    const mine = await getActivityFeed(alex, { limit: 20, actor: "me" });
    expect(mine.entries.length).toBeGreaterThan(0);
    expect(mine.entries.every((entry) => entry.userId === alex.userId)).toBe(true);
    expect(mine.entries.every((entry) => !entry.actor?.startsWith("token:"))).toBe(true);
    expect(
      mine.entries.flatMap((entry) => entry.events).some((event) => event.id === blairUpdateEvent?.id),
    ).toBe(false);

    const owner = await getActivityFeed(alex, { limit: 20, actor: "owner" });
    expect(owner.entries.some((entry) => entry.userId === blair.userId)).toBe(true);
    expect(owner.entries.every((entry) => !entry.actor?.startsWith("token:"))).toBe(true);
  });

  it("marks note saves and task output with the account id next to the label", async () => {
    const ctx = await createTestCtx({ actor: "alex" });
    const board = await createBoard(ctx, { name: "Ids" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    expect(task.createdBy).toBe("alex");
    expect(task.createdByUserId).toBe(ctx.userId);
    const comment = await createComment(ctx, task.id, "Hello");
    expect(comment.authorUserId).toBe(ctx.userId);
    const activity = await listActivity(ctx, { taskId: task.id, limit: 10 });
    expect(activity.every((entry) => entry.userId === ctx.userId)).toBe(true);
    const target = await createTask(ctx, { boardId: board.id, title: "Target" });
    await updateTask(ctx, task.id, { notes: "See @IDS-2" });
    const mentioned = await listMentionedIn(ctx, target.id);
    expect(mentioned[0]).toMatchObject({ actor: "alex", userId: ctx.userId });
  });
});

describe("activity feed cursor validation", () => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

  it("rejects malformed cursors", async () => {
    const ctx = await createTestCtx();
    for (const cursor of [
      { at: "garbage", id: "a" },
      { at: "0000-01-01T00:00:00.000Z", id: "a" },
      { at: "2026-12-27T10:00:00.000Z" },
      { at: "2026-12-27T10:00:00.000Z", rowId: 1 },
      { at: "2026-12-27T10:00:00.000Z", id: "a".repeat(101) },
      null,
      [],
    ]) {
      await expect(getActivityFeed(ctx, { cursor: encode(cursor) })).rejects.toMatchObject({
        code: "invalid",
      });
    }
    await expect(getActivityFeed(ctx, { cursor: "%%%" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("names the last event by its id, and goes on by time when that is gone or somebody else's", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = await createTestCtx({ actor: "alex", now: () => now });
    const board = await createBoard(ctx, { name: "Feed" });
    const tasks: string[] = [];
    for (const title of ["Old", "Middle", "New"]) {
      now = new Date(now.getTime() + 10 * 60_000);
      tasks.unshift((await createTask(ctx, { boardId: board.id, title })).id);
    }
    const first = await getActivityFeed(ctx, { limit: 1 });
    const cursor = JSON.parse(Buffer.from(first.nextCursor ?? "", "base64url").toString("utf8"));
    expect(cursor).toEqual({ at: now.toISOString(), id: first.entries[0]?.events[0]?.id });
    const unknown = await getActivityFeed(ctx, { cursor: encode({ ...cursor, id: "elsewhere" }) });
    expect(unknown.entries.map((entry) => entry.task.id)).toEqual(tasks);
  });

  it.each([false, true])("skips nothing of one moment (event it goes on from gone: %s)", async (isGone) => {
    const ctx = await createTestCtx({ actor: "alex", now: () => new Date("2026-12-22T10:00:00.000Z") });
    const board = await createBoard(ctx, { name: "Feed" });
    const tasks: string[] = [];
    for (const title of ["A", "B", "C", "D", "E"]) {
      tasks.unshift((await createTask(ctx, { boardId: board.id, title })).id);
    }
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const page = await getActivityFeed(ctx, { limit: 2, cursor });
      pages.push(page.entries.map((entry) => entry.task.id));
      cursor = page.nextCursor ?? undefined;
      if (isGone && pages.length === 1) {
        const last = page.entries.at(-1)?.events.at(-1)?.id ?? "";
        await testDb(ctx).delete(schema.taskActivity).where(eq(schema.taskActivity.id, last));
      }
    } while (cursor && pages.length < 10);
    const [a, b, c, d, e] = [...tasks].reverse();
    // Without the event its whole moment comes again, but for the event itself.
    expect(pages).toEqual(
      isGone
        ? [
            [e, d],
            [e, c],
            [b, a],
          ]
        : [[e, d], [c, b], [a]],
    );
  });
});

describe("agent prompt", () => {
  it("builds full and minimal prompt text without the product name", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = await createTestCtx({
      actor: "alex",
      now: () => now,
      baseUrl: "https://tasks.example",
    });
    const board = await createBoard(ctx, { name: "Website", key: "WEB" });
    const dependency = await createTask(ctx, { boardId: board.id, title: "Contract", status: "done" });
    const openDependency = await createTask(ctx, { boardId: board.id, title: "API" });
    await createProperty(ctx, board.id, { name: "Effort", type: "number" });
    const longNotes = `${"Long note line. ".repeat(400)}END OF NOTES`;
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Build page",
      notes: longNotes,
      priority: "high",
      dueAt: "2026-12-23T09:00:00.000Z",
      dependsOn: [dependency.id, openDependency.id],
      properties: { Effort: 8 },
    });
    await createTask(ctx, { boardId: board.id, title: "Done child", status: "done", parentTaskId: task.id });
    await createTask(ctx, { boardId: board.id, title: "Open child", parentTaskId: task.id });
    for (let i = 1; i <= 6; i++) {
      now = new Date(now.getTime() + 1000);
      await createComment(ctx, task.id, `Comment ${i}`);
    }

    const full = await buildAgentPrompt(ctx, task.identifier);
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
    expect(full).toContain(`https://tasks.example/workspace/boards/${task.boardId}?task=${task.identifier}`);
    expect(full.toLowerCase()).not.toContain("taskboard");

    const minimal = await createTask(ctx, { boardId: board.id, title: "Small" });
    const short = await buildAgentPrompt(ctx, minimal.identifier);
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

  it("shows comment times in the owner's local time", async () => {
    const ctx = await createTestCtx({
      actor: "alex",
      tz: "America/New_York",
      now: () => new Date("2026-12-22T10:00:00.000Z"),
    });
    const board = await createBoard(ctx, { name: "Local time" });
    const task = await createTask(ctx, { boardId: board.id, title: "Timed" });
    await createComment(ctx, task.id, "Hello");
    expect(await buildAgentPrompt(ctx, task.identifier)).toContain(
      "- alex (2026-12-22 05:00 America/New_York):",
    );
  });
});
