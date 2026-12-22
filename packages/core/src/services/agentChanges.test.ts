import { describe, expect, it } from "vitest";
import {
  activityUnseenCounts,
  completeTask,
  createBoard,
  createComment,
  createLabel,
  createProperty,
  createTask,
  createTestCtx,
  deleteLabel,
  deleteProperty,
  dismissQuestion,
  getAgentChanges,
  getSettings,
  listActivity,
  markAgentChangesSeen,
  moveTask,
  setTaskLabels,
  updateStage,
  updateTask,
} from "../index";

describe("agent changes feed", () => {
  it("reduces events to net changes per task with resolved names", () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const events: string[] = [];
    const ctx = createTestCtx({
      now: () => now,
      onChange: (event) => events.push(`${event.entity}.${event.action}`),
    });
    const board = createBoard(ctx, { name: "Website" });
    const [backlog, doing] = board.stages;
    if (!backlog || !doing) throw new Error("stages missing");
    const label = createLabel(ctx, board.id, { name: "Urgent" });
    createProperty(ctx, board.id, { name: "Effort", type: "number" });
    const task = createTask(ctx, {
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
    updateTask(agent, task.id, { properties: { Effort: 6 } });
    tick();
    updateTask(agent, task.id, { properties: { Effort: 8 } });
    tick();
    updateTask(agent, task.id, { title: "Temp" });
    tick();
    updateTask(agent, task.id, { title: "Original" });
    tick();
    updateTask(agent, task.id, { notes: "draft" });
    tick();
    updateTask(agent, task.id, { notes: "final" });
    tick();
    moveTask(agent, task.id, { stageId: doing.id });
    tick();
    setTaskLabels(agent, task.id, [label.id]);
    tick();
    createComment(agent, task.id, "First");
    tick();
    createComment(agent, task.id, "Last");
    tick();
    // Later rename/delete must not lose the names recorded at the time of the change.
    updateStage(ctx, doing.id, { name: "In progress" });
    deleteLabel(ctx, label.id);

    const feed = getAgentChanges(ctx);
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

    const marked = markAgentChangesSeen(ctx, { eventId: feed.latestEventId ?? "" });
    expect(events).toContain("setting.updated");
    expect(marked.agentSeenAt).toBe(entry.lastChangeAt);
    expect(getSettings(ctx.db).agentSeenAt).toBe(entry.lastChangeAt);
    expect(getAgentChanges(ctx).total).toBe(0);
  });

  it("leaves out a task whose only unseen agent change is an open question and counts it once in the sidebar", () => {
    const ctx = createTestCtx({ now: () => new Date("2026-12-22T10:00:00.000Z") });
    const board = createBoard(ctx, { name: "Questions" });
    const task = createTask(ctx, { boardId: board.id, title: "Ask" });
    const agent = { ...ctx, actor: "token:Claude" };
    createComment(agent, task.id, "Which colour?", { needsAnswer: true });

    const feed = getAgentChanges(ctx);
    expect(feed.entries).toEqual([]);
    expect(feed.total).toBe(0);
    const unseen = activityUnseenCounts(ctx);
    expect(unseen.count).toBe(1);
    expect(unseen.questions).toBe(1);
    expect(unseen.agentChanges).toBe(0);
  });

  it("counts the same agent-changed tasks before and after a question is answered or dismissed", () => {
    const ctx = createTestCtx({ now: () => new Date("2026-12-22T10:00:00.000Z") });
    const board = createBoard(ctx, { name: "Counts" });
    const changed = createTask(ctx, { boardId: board.id, title: "Changed" });
    const answered = createTask(ctx, { boardId: board.id, title: "Answered" });
    const dismissed = createTask(ctx, { boardId: board.id, title: "Dismissed" });
    const stillOpen = createTask(ctx, { boardId: board.id, title: "Still open" });
    const agent = { ...ctx, actor: "token:Claude" };
    updateTask(agent, changed.id, { priority: "high" });
    createComment(agent, answered.id, "Which colour?", { needsAnswer: true });
    const dismissedQuestion = createComment(agent, dismissed.id, "Which size?", { needsAnswer: true });
    createComment(agent, stillOpen.id, "Which day?", { needsAnswer: true });

    const same = () => {
      const feed = getAgentChanges(ctx);
      const unseen = activityUnseenCounts(ctx);
      expect(unseen.agentChanges).toBe(feed.total);
      expect(unseen.count).toBe(4);
      return { feed, unseen };
    };

    const before = same();
    expect(before.feed.total).toBe(1);
    expect(before.unseen.questions).toBe(3);

    createComment(ctx, answered.id, "Blue.");
    const afterAnswer = same();
    expect(afterAnswer.feed.total).toBe(2);
    expect(afterAnswer.unseen.questions).toBe(2);

    dismissQuestion(ctx, dismissedQuestion.id);
    const afterDismiss = same();
    expect(afterDismiss.feed.total).toBe(3);
    expect(afterDismiss.unseen.questions).toBe(1);
  });

  it("leaves changes that arrive between reading the feed and marking it seen unseen", () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = createTestCtx({ now: () => now });
    const board = createBoard(ctx, { name: "Feed" });
    const a = createTask(ctx, { boardId: board.id, title: "A" });
    const b = createTask(ctx, { boardId: board.id, title: "B" });
    const c = createTask(ctx, { boardId: board.id, title: "C" });
    const agent = { ...ctx, actor: "token:Codex" };
    const tick = () => {
      now = new Date(now.getTime() + 60_000);
    };

    tick();
    updateTask(agent, a.id, { priority: "high" });
    const first = getAgentChanges(ctx);
    expect(first.entries.map((entry) => entry.task.id)).toEqual([a.id]);

    tick();
    updateTask(agent, b.id, { priority: "high" });
    const afterEventId = markAgentChangesSeen(ctx, { eventId: first.latestEventId ?? "" });
    expect(afterEventId.agentSeenAt).toBe(first.entries[0]?.lastChangeAt);
    const second = getAgentChanges(ctx);
    expect(second.entries.map((entry) => entry.task.id)).toEqual([b.id]);

    tick();
    updateTask(agent, c.id, { priority: "low" });
    markAgentChangesSeen(ctx, { at: second.entries[0]?.lastChangeAt ?? "" });
    const third = getAgentChanges(ctx);
    expect(third.entries.map((entry) => entry.task.id)).toEqual([c.id]);
    expect(third.total).toBe(1);
    expect(third.entries[0]?.changes.fields).toContainEqual({
      field: "priority",
      label: "Priority",
      from: "none",
      to: "low",
    });
  });

  it("returns one entry per task, never one per event, and rolls subtask completions up", () => {
    let now = new Date("2026-12-22T10:00:00.000Z");
    const ctx = createTestCtx({ now: () => now });
    const board = createBoard(ctx, { name: "Tasks" });
    const parent = createTask(ctx, { boardId: board.id, title: "Parent" });
    const child = createTask(ctx, { boardId: board.id, title: "Child task", parentTaskId: parent.id });
    const agent = { ...ctx, actor: "token:Claude" };
    const tick = () => {
      now = new Date(now.getTime() + 60_000);
    };

    tick();
    updateTask(agent, parent.id, { title: "Parent edited" });
    tick();
    updateTask(agent, parent.id, { priority: "high" });
    tick();
    createComment(agent, parent.id, "One");
    tick();
    createComment(agent, parent.id, "Two");
    tick();
    updateTask(agent, child.id, { title: "Child edited" });
    tick();
    completeTask(agent, child.id);
    const feed = getAgentChanges(ctx);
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

  it("resolves activity old/new names even after a stage, label or property is renamed or deleted", () => {
    const ctx = createTestCtx();
    const board = createBoard(ctx, { name: "Activity" });
    const [backlog, doing] = board.stages;
    if (!backlog || !doing) throw new Error("stages missing");
    const label = createLabel(ctx, board.id, { name: "Bug" });
    const property = createProperty(ctx, board.id, { name: "Effort", type: "number" });
    const task = createTask(ctx, { boardId: board.id, title: "Task" });
    const agent = { ...ctx, actor: "token:Claude" };
    updateTask(agent, task.id, {
      stageId: doing.id,
      properties: { Effort: 5 },
    });
    updateTask(agent, task.id, { properties: { Effort: 8 } });
    setTaskLabels(agent, task.id, [label.id]);
    updateStage(ctx, doing.id, { name: "Renamed" });
    deleteLabel(ctx, label.id);
    deleteProperty(ctx, property.id);

    const entries = listActivity(ctx, { taskId: task.id, limit: 50 });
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
});
