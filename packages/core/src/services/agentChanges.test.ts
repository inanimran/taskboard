import * as schema from "@taskboard/database/schema";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  activityUnseenCounts,
  completeTask,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  deleteLabel,
  deleteProperty,
  dismissQuestion,
  getAgentChanges,
  getSettings,
  getTask,
  listActivity,
  markAgentChangesSeen,
  moveTask,
  removeAttachment,
  setDefaultBoard,
  setTaskLabels,
  updateStage,
  updateTask,
} from "../index";
import { createTestCtx, createTestFiles, testDb } from "../testing";
import { isEffectiveAgentActivity, listUnseenAgentActivity, loadAgentChangedTaskIds } from "./agentActivity";

describe("agent changes feed", () => {
  it("reduces events to net changes per task with resolved names", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const events: string[] = [];
    const ctx = await createTestCtx({
      now: () => now,
      onChange: (event) => events.push(`${event.entity}.${event.action}`),
    });
    const board = await createBoard(ctx, { name: "Website" });
    const [backlog, doing] = board.stages;
    if (!backlog || !doing) throw new Error("stages missing");
    const label = await createLabel(ctx, board.id, { name: "Urgent" });
    await createProperty(ctx, board.id, { name: "Effort", type: "number" });
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Original",
      notes: "old",
      properties: { Effort: 5 },
    });

    const agent = { ...ctx, actor: "token:Claude", now: () => now };
    const tick = () => {
      now = new Date(now.getTime() + 60_000);
    };
    tick();
    await updateTask(agent, task.id, { properties: { Effort: 6 } });
    tick();
    await updateTask(agent, task.id, { properties: { Effort: 8 } });
    tick();
    await updateTask(agent, task.id, { title: "Temp" });
    tick();
    await updateTask(agent, task.id, { title: "Original" });
    tick();
    await updateTask(agent, task.id, { notes: "draft" });
    tick();
    await updateTask(agent, task.id, { notes: "final" });
    tick();
    await moveTask(agent, task.id, { stageId: doing.id });
    tick();
    await setTaskLabels(agent, task.id, [label.id]);
    tick();
    await createComment(agent, task.id, "First");
    tick();
    await createComment(agent, task.id, "Last");
    tick();
    // Later rename/delete must not lose the names recorded at the time of the change.
    await updateStage(ctx, doing.id, { name: "In progress" });
    await deleteLabel(ctx, label.id);

    const feed = await getAgentChanges(ctx);
    expect(feed.total).toBe(1);
    expect(feed.entries).toHaveLength(1);
    const entry = feed.entries[0];
    if (!entry) throw new Error("entry missing");
    expect(entry.task).toMatchObject({
      id: task.id,
      identifier: task.identifier,
      title: "Original",
      boardId: board.id,
      boardName: "Website",
      status: "open",
      stageId: doing.id,
      deleted: false,
    });
    expect(entry.agents).toEqual(["Claude"]);
    expect(entry.changes.created).toBe(false);
    expect(entry.changes.notes).toEqual({ from: "old", to: "final" });
    expect(entry.changes.comments).toEqual({ count: 2, lastAgentComment: "Last" });
    expect(entry.changes.subtasks).toEqual({ completed: [], reopened: [] });
    const fields = new Map(entry.changes.fields.map((field) => [field.label, field]));
    expect(fields.get("Title")).toBeUndefined();
    expect(fields.get("Effort")).toMatchObject({ field: "property", from: 5, to: 8 });
    expect(fields.get("Stage")).toMatchObject({
      field: "stage",
      from: { id: backlog.id, name: "Backlog" },
      to: { id: doing.id, name: "Doing" },
    });
    expect(fields.get("Labels")).toMatchObject({
      field: "labels",
      from: [],
      to: [{ id: label.id, name: "Urgent" }],
    });

    const marked = await markAgentChangesSeen(ctx, { eventId: feed.latestEventId ?? "" });
    expect(events).toContain("setting.updated");
    expect(marked.personal.agentSeenAt).toBe(entry.lastChangeAt);
    expect((await getSettings(ctx)).personal.agentSeenAt).toBe(entry.lastChangeAt);
    expect((await getAgentChanges(ctx)).total).toBe(0);
  });

  it("names the files an agent attached and removed, and none that it took back itself", async () => {
    const ctx = await createTestCtx();
    const agent = { ...ctx, actor: "token:Claude" };
    const task = await createTask(ctx, { title: "Report" });
    const child = await createTask(ctx, { title: "Part", parentTaskId: task.id });
    const { upload } = createTestFiles();
    const { attachment: old } = await upload(ctx, task.id, { name: "old.txt" });
    await upload(agent, task.id, { name: "new.txt" });
    await upload(agent, child.id, { name: "part.txt" });
    const { attachment: mistake } = await upload(agent, task.id, { name: "mistake.txt" });
    await removeAttachment(agent, mistake?.id ?? "");
    await removeAttachment(agent, old?.id ?? "");
    const { entries } = await getAgentChanges(ctx);
    const named = (name: string) => ({ id: expect.any(String), name });
    expect(entries.map(({ changes }) => changes.fields)).toEqual([
      [
        { field: "attachment", label: "Attachment", from: null, to: named("new.txt") },
        {
          ...{ field: "attachment", label: "Attachment", from: null, to: named("part.txt") },
          subtask: { id: child.id, title: "Part" },
        },
        { field: "attachment", label: "Attachment", from: named("old.txt"), to: null },
      ],
    ]);
  });

  it("leaves out a task whose only unseen agent change is an open question and counts it once in the sidebar", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-12-22T10:00:00.000Z") });
    const board = await createBoard(ctx, { name: "Questions" });
    const task = await createTask(ctx, { boardId: board.id, title: "Ask" });
    const agent = { ...ctx, actor: "token:Claude" };
    await createComment(agent, task.id, "Which colour?", { needsAnswer: true });

    const feed = await getAgentChanges(ctx);
    expect(feed.entries).toEqual([]);
    expect(feed.total).toBe(0);
    const unseen = await activityUnseenCounts(ctx);
    expect(unseen.count).toBe(1);
    expect(unseen.questions).toBe(1);
    expect(unseen.agentChanges).toBe(0);
  });

  it("counts the same agent-changed tasks before and after a question is answered or dismissed", async () => {
    const ctx = await createTestCtx({ now: () => new Date("2026-12-22T10:00:00.000Z") });
    const board = await createBoard(ctx, { name: "Counts" });
    const changed = await createTask(ctx, { boardId: board.id, title: "Changed" });
    const answered = await createTask(ctx, { boardId: board.id, title: "Answered" });
    const dismissed = await createTask(ctx, { boardId: board.id, title: "Dismissed" });
    const stillOpen = await createTask(ctx, { boardId: board.id, title: "Still open" });
    const agent = { ...ctx, actor: "token:Claude" };
    await updateTask(agent, changed.id, { priority: "high" });
    await createComment(agent, answered.id, "Which colour?", { needsAnswer: true });
    const dismissedQuestion = await createComment(agent, dismissed.id, "Which size?", { needsAnswer: true });
    await createComment(agent, stillOpen.id, "Which day?", { needsAnswer: true });

    const same = async () => {
      const feed = await getAgentChanges(ctx);
      const unseen = await activityUnseenCounts(ctx);
      expect(unseen.agentChanges).toBe(feed.total);
      expect(unseen.count).toBe(4);
      return { feed, unseen };
    };

    const before = await same();
    expect(before.feed.total).toBe(1);
    expect(before.unseen.questions).toBe(3);

    await createComment(ctx, answered.id, "Blue.");
    const afterAnswer = await same();
    expect(afterAnswer.feed.total).toBe(2);
    expect(afterAnswer.unseen.questions).toBe(2);

    await dismissQuestion(ctx, dismissedQuestion.id);
    const afterDismiss = await same();
    expect(afterDismiss.feed.total).toBe(3);
    expect(afterDismiss.unseen.questions).toBe(1);
  });

  it("leaves changes that arrive between reading the feed and marking it seen unseen", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const board = await createBoard(ctx, { name: "Feed" });
    const a = await createTask(ctx, { boardId: board.id, title: "A" });
    const b = await createTask(ctx, { boardId: board.id, title: "B" });
    const c = await createTask(ctx, { boardId: board.id, title: "C" });
    const agent = { ...ctx, actor: "token:Codex" };
    const tick = () => {
      now = new Date(now.getTime() + 60_000);
    };

    tick();
    await updateTask(agent, a.id, { priority: "high" });
    const first = await getAgentChanges(ctx);
    expect(first.entries.map((entry) => entry.task.id)).toEqual([a.id]);

    tick();
    await updateTask(agent, b.id, { priority: "high" });
    const afterEventId = await markAgentChangesSeen(ctx, { eventId: first.latestEventId ?? "" });
    expect(afterEventId.personal.agentSeenAt).toBe(first.entries[0]?.lastChangeAt);
    const second = await getAgentChanges(ctx);
    expect(second.entries.map((entry) => entry.task.id)).toEqual([b.id]);

    tick();
    await updateTask(agent, c.id, { priority: "low" });
    await markAgentChangesSeen(ctx, { at: second.entries[0]?.lastChangeAt ?? "" });
    const third = await getAgentChanges(ctx);
    expect(third.entries.map((entry) => entry.task.id)).toEqual([c.id]);
    expect(third.total).toBe(1);
    expect(third.entries[0]?.changes.fields).toContainEqual({
      field: "priority",
      label: "Priority",
      from: "none",
      to: "low",
    });
  });

  it("returns one entry per task, never one per event, and rolls subtask completions up", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const board = await createBoard(ctx, { name: "Tasks" });
    const parent = await createTask(ctx, { boardId: board.id, title: "Parent" });
    const child = await createTask(ctx, { boardId: board.id, title: "Child task", parentTaskId: parent.id });
    const agent = { ...ctx, actor: "token:Claude" };
    const tick = () => {
      now = new Date(now.getTime() + 60_000);
    };

    tick();
    await updateTask(agent, parent.id, { title: "Parent edited" });
    tick();
    await updateTask(agent, parent.id, { priority: "high" });
    tick();
    await createComment(agent, parent.id, "One");
    tick();
    await createComment(agent, parent.id, "Two");
    tick();
    await updateTask(agent, child.id, { title: "Child edited" });
    tick();
    await completeTask(agent, child.id);
    const feed = await getAgentChanges(ctx);
    expect(feed.total).toBe(1);
    expect(feed.entries).toHaveLength(1);
    expect(feed.entries[0]?.task.id).toBe(parent.id);
    expect(feed.entries[0]?.changes.comments.count).toBe(2);
    expect(feed.entries[0]?.changes.subtasks.completed).toEqual(["Child edited"]);
    const rootLabels = feed.entries[0]?.changes.fields
      .filter((field) => !field.subtask)
      .map((field) => field.label);
    expect(rootLabels).toEqual(["Title", "Priority"]);
  });

  it("resolves activity old/new names even after a stage, label or property is renamed or deleted", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Activity" });
    const [backlog, doing] = board.stages;
    if (!backlog || !doing) throw new Error("stages missing");
    const label = await createLabel(ctx, board.id, { name: "Bug" });
    const property = await createProperty(ctx, board.id, { name: "Effort", type: "number" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    const agent = { ...ctx, actor: "token:Claude" };
    await updateTask(agent, task.id, {
      stageId: doing.id,
      properties: { Effort: 5 },
    });
    await updateTask(agent, task.id, { properties: { Effort: 8 } });
    await setTaskLabels(agent, task.id, [label.id]);
    await updateStage(ctx, doing.id, { name: "Renamed" });
    await deleteLabel(ctx, label.id);
    await deleteProperty(ctx, property.id);

    const entries = await listActivity(ctx, { taskId: task.id, limit: 50 });
    const moved = entries.find((entry) => entry.action === "task.moved");
    const changes = moved?.details?.changes as Record<string, Record<string, unknown>> | undefined;
    expect(changes?.stageId).toMatchObject({
      from: backlog.id,
      to: doing.id,
      fromName: "Backlog",
      toName: "Doing",
    });
    const propUpdate = entries.find(
      (entry) =>
        entry.action === "task.updated" &&
        JSON.stringify(entry.details).includes('"Effort":{"from":5,"to":8}'),
    );
    expect(propUpdate).toBeTruthy();
    const labels = entries.find((entry) => entry.action === "task.labels_set");
    expect(labels?.details).toMatchObject({
      toLabels: [{ id: label.id, name: "Bug" }],
    });
  });

  it("evaluates effective agent activity in SQL exactly like JS for odd details", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const board = await createBoard(ctx, { name: "Odd details" });
    const actions = [
      "task.updated",
      "task.moved",
      "task.properties_set",
      "task.labels_set",
      "task.depends_on_set",
      "task.created",
      "task.reordered",
    ];
    const oddDetails: unknown[] = [
      null,
      {},
      5,
      "scalar",
      true,
      [],
      [1],
      { changes: null },
      { changes: [] },
      { changes: { title: { from: "a", to: "b" } } },
      { changes: { position: { from: 1, to: 2 } } },
      { properties: null },
      { properties: [] },
      { properties: {} },
      { properties: { Area: "x" } },
      { from: 1, to: "1" },
      { from: [1], to: [1] },
      { from: "a", to: "b" },
    ];
    const cases = actions.flatMap((action) => oddDetails.map((details) => ({ action, details })));
    const tasks = [];
    for (let index = 0; index < cases.length; index++) {
      tasks.push(await createTask(ctx, { boardId: board.id, title: `Case ${index}` }));
    }
    now = new Date(now.getTime() + 60_000);
    await markAgentChangesSeen(ctx, { at: now.toISOString() });
    now = new Date(now.getTime() + 60_000);
    const rows: { id: string; taskId: string; action: string; details: unknown }[] = [];
    for (const [index, item] of cases.entries()) {
      const task = tasks[index];
      if (!task) throw new Error("missing task");
      const id = `odd-${index}`;
      rows.push({ id, taskId: task.id, action: item.action, details: item.details });
      await ctx.ws.insert(schema.taskActivity).values({
        id,
        taskId: task.id,
        boardId: board.id,
        action: item.action,
        actor: "token:agent",
        details: item.details as never,
        at: now.toISOString(),
      });
    }
    const expected = new Set(
      rows
        .filter((row) => isEffectiveAgentActivity(row.action, row.details as Record<string, unknown> | null))
        .map((row) => row.taskId),
    );
    const jsRows = new Set((await listUnseenAgentActivity(ctx)).map((row) => row.taskId));
    const sqlRows = await loadAgentChangedTaskIds(ctx);
    expect(jsRows).toEqual(expected);
    expect(sqlRows).toEqual(expected);
  });

  it("writes the seen marker to the person's membership and sends the event only to them", async () => {
    const now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const audience: unknown[] = [];
    const tracked = { ...ctx, onChange: (event: { audience?: unknown }) => audience.push(event.audience) };
    await ctx.ws.update(schema.workspaceMembers).set({ agentSeenAt: null, agentSeenSeq: null });
    const marked = await markAgentChangesSeen(tracked, { at: now.toISOString() });
    expect(marked.personal.agentSeenAt).toBe(now.toISOString());
    const rows = await tracked.ws.select().from(schema.workspaceMembers);
    expect(rows.find((row) => row.userId === tracked.userId)).toMatchObject({
      agentSeenAt: now.toISOString(),
      agentSeenSeq: 0,
    });
    expect(audience).toContainEqual({ userIds: [tracked.userId], sessionsOnly: true });
  });

  it("keeps seen markers and agent flags apart for two people", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const alex = await createTestCtx({ actor: "alex", now: () => now });
    const blair = await createTestCtx({
      db: testDb(alex),
      actor: "blair",
      now: () => now,
      onChange: () => undefined,
    });
    const board = await createBoard(alex, { name: "Shared" });
    const task = await createTask(alex, { boardId: board.id, title: "Task" });
    const agent = { ...alex, actor: "token:Claude", now: () => now };
    now = new Date("2026-12-22T10:01:00.000Z");
    await updateTask(agent, task.id, { priority: "high" });
    expect((await getAgentChanges(alex)).total).toBe(1);
    expect((await getAgentChanges(blair)).total).toBe(1);
    expect((await getTask(alex, task.id))?.agentChanged).toBe(true);
    expect((await getTask(blair, task.id))?.agentChanged).toBe(true);
    const marked = await markAgentChangesSeen(alex, {
      eventId: (await getAgentChanges(alex)).latestEventId ?? "",
    });
    expect(marked.personal.agentSeenAt).toBe(now.toISOString());
    expect((await getAgentChanges(alex)).total).toBe(0);
    expect((await getAgentChanges(blair)).total).toBe(1);
    expect((await getTask(alex, task.id))?.agentChanged).toBe(false);
    expect((await getTask(blair, task.id))?.agentChanged).toBe(true);
    expect((await activityUnseenCounts(alex)).agentChanges).toBe(0);
    expect((await activityUnseenCounts(blair)).agentChanges).toBe(1);
  });

  it("counts a missing marker from account creation and fills it when setting a default board", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = await createTestCtx({ actor: "alex", now: () => now });
    await ctx.server
      .update(schema.users)
      .set({ createdAt: now.toISOString() })
      .where(eq(schema.users.id, ctx.userId as string));
    const board = await createBoard(ctx, { name: "Marker board" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    now = new Date("2026-12-22T10:01:00.000Z");
    const agent = { ...ctx, actor: "token:Claude", now: () => now };
    await updateTask(agent, task.id, { priority: "high" });

    const clearMarker = () =>
      ctx.ws
        .update(schema.workspaceMembers)
        .set({ agentSeenAt: null, agentSeenSeq: null })
        .where(eq(schema.workspaceMembers.userId, ctx.userId as string));
    await clearMarker();
    expect((await getAgentChanges(ctx)).total).toBe(1);

    await setDefaultBoard(ctx, board.id);
    const [state] = await ctx.ws
      .select()
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.userId, ctx.userId as string));
    expect(state?.agentSeenAt).not.toBeNull();
    expect(state?.agentSeenSeq).not.toBeNull();
    expect((await getAgentChanges(ctx)).total).toBe(1);

    await clearMarker();
    expect((await getAgentChanges(ctx)).total).toBe(1);
  });

  it("uses seq consistently for latestEventId, the time path and the regress check", async () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = await createTestCtx({ now: () => now });
    const board = await createBoard(ctx, { name: "Seq feed" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    const last = await markAgentChangesSeen(ctx, { at: now.toISOString() });
    expect(last.personal.agentSeenAt).toBe(now.toISOString());

    const insertAgent = async (id: string, at: string, changes: Record<string, unknown>) => {
      await ctx.ws.insert(schema.taskActivity).values({
        id,
        taskId: task.id,
        boardId: board.id,
        action: "task.updated",
        actor: "token:Claude",
        details: { changes },
        at,
      });
    };
    await insertAgent("low-seq-later-at", "2026-12-22T10:02:00.000Z", {
      title: { from: "Task", to: "Later at" },
    });
    await insertAgent("high-seq-earlier-at", "2026-12-22T10:01:00.000Z", {
      title: { from: "Task", to: "Earlier at" },
    });
    const feed = await getAgentChanges(ctx);
    expect(feed.entries.map((entry) => entry.lastEventId)).toEqual(["high-seq-earlier-at"]);
    expect(feed.latestEventId).toBe("high-seq-earlier-at");
    await markAgentChangesSeen(ctx, { eventId: feed.latestEventId ?? "" });
    expect((await getAgentChanges(ctx)).total).toBe(0);

    // A marker from the time path picks the highest seq, not the latest at, and never regresses.
    await ctx.ws.delete(schema.taskActivity).where(eq(schema.taskActivity.boardId, board.id));
    await insertAgent("time-row", "2026-12-22T10:02:00.000Z", {
      title: { from: "Task", to: "Time row" },
    });
    await insertAgent("after-time-row", "2026-12-22T10:01:00.000Z", {
      title: { from: "Task", to: "After time" },
    });
    now = new Date("2026-12-22T10:03:00.000Z");
    const timed = await markAgentChangesSeen(ctx, { at: "2026-12-22T10:03:00.000Z" });
    expect(timed.personal.agentSeenAt).toBe("2026-12-22T10:03:00.000Z");
    expect((await getAgentChanges(ctx)).total).toBe(0);

    // Lower seq but later at must not move the marker back.
    await ctx.ws.delete(schema.taskActivity).where(eq(schema.taskActivity.boardId, board.id));
    await insertAgent("low-seq-late-at", "2026-12-22T10:09:00.000Z", {
      title: { from: "Task", to: "Low late" },
    });
    await insertAgent("high-seq-early-at", "2026-12-22T10:08:00.000Z", {
      title: { from: "Task", to: "High early" },
    });
    await markAgentChangesSeen(ctx, { eventId: "high-seq-early-at" });
    expect((await getAgentChanges(ctx)).total).toBe(0);
    const stored = await ctx.ws
      .select({
        at: schema.workspaceMembers.agentSeenAt,
        seq: schema.workspaceMembers.agentSeenSeq,
      })
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.userId, ctx.userId as string));
    const seqOf = async (id: string) =>
      Number(
        (
          await ctx.ws
            .select({ seq: schema.taskActivity.seq })
            .from(schema.taskActivity)
            .where(eq(schema.taskActivity.id, id))
        )[0]?.seq,
      );
    const highSeq = await seqOf("high-seq-early-at");
    expect(stored[0]?.seq).toBe(highSeq);
    await markAgentChangesSeen(ctx, { eventId: "low-seq-late-at" });
    const storedAfter = await ctx.ws
      .select({ seq: schema.workspaceMembers.agentSeenSeq })
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.userId, ctx.userId as string));
    expect(Number(storedAfter[0]?.seq)).toBe(highSeq);
    expect((await getAgentChanges(ctx)).total).toBe(0);
  });

  it("rejects a seen marker in year zero", async () => {
    const ctx = await createTestCtx();
    await expect(markAgentChangesSeen(ctx, { at: "0000-01-01T00:00:00.000Z" })).rejects.toMatchObject({
      code: "invalid",
    });
  });
});

it("still reads the history after a text with half an emoji in it", async () => {
  const owner = await createTestCtx({ actor: "owner", role: "owner" });
  const agent = { ...owner, actor: "token:agent", role: null };
  const board = await createBoard(owner, { name: "Emoji" });
  const task = await createTask(agent, { boardId: board.id, title: "Whole 👍", notes: "x" });
  const half = "Half \ud83d, whole 👍 and the letters \\ud83d";
  await updateTask(agent, task.id, { title: half, notes: `${half} below` });
  await updateTask(owner, task.id, { notes: `${half} again` });
  const property = await createProperty(owner, board.id, { name: "Mood", type: "text" });
  await updateTask(owner, task.id, { properties: { [property.id]: half } });

  const shown = half.replace("\ud83d,", "\ufffd,");
  const saved = await getTask(owner, task.id);
  expect([saved?.title, saved?.properties?.[property.id]]).toEqual([shown, shown]);
  expect((await getAgentChanges(owner)).total).toBe(1);
  const history = JSON.stringify(await listActivity(owner, { taskId: task.id, limit: 10 }));
  expect(history).toContain(JSON.stringify(`${shown} again`));
  expect(history).not.toMatch(/[^\\]\\ud83d/);
});
