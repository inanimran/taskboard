import * as schema from "@taskboard/database/schema";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  agentQuestionDigests,
  countComments,
  createBoard,
  createComment,
  createLabel,
  createTask,
  deleteComment,
  deleteLabel,
  getTask,
  homeTaskGroups,
  listActivity,
  listComments,
  listLabels,
  listOpenQuestions,
  listTasks,
  listTrash,
  restoreBatch,
  restoreComment,
  ServiceError,
  setTaskLabels,
  taskLabelIds,
  updateComment,
  updateLabel,
  updateTask,
  validateLabelIds,
} from "../index";
import { createTestCtx, testDb } from "../testing";

const must = <T>(value: T | null | undefined): T => {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
};

async function expectError(fn: () => Promise<unknown>, code: string): Promise<void> {
  try {
    await fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe(code);
    return;
  }
  throw new Error(`expected ServiceError ${code}`);
}

describe("labels", () => {
  it("orders label names by byte order, not locale order", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Label order" });
    for (const name of ["éclair", "apple", "Zebra", "Äpfel"]) {
      await createLabel(ctx, board.id, { name });
    }
    await ctx.ws.update(schema.labels).set({ position: 0 }).where(eq(schema.labels.boardId, board.id));
    expect((await listLabels(ctx, board.id)).map((label) => label.name)).toEqual([
      "Zebra",
      "apple",
      "Äpfel",
      "éclair",
    ]);
  });

  it("rejects duplicate label names by the database lower() rule", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Label names" });
    const first = await createLabel(ctx, board.id, { name: "İ" });
    await expectError(async () => await createLabel(ctx, board.id, { name: "i" }), "conflict");
    const other = await createLabel(ctx, board.id, { name: "Other" });
    await expectError(async () => await updateLabel(ctx, other.id, { name: "i" }), "conflict");
    expect(first.name).toBe("İ");
  });

  it("validates and deletes labels across more than one inArray chunk", async () => {
    const taskEvents: string[] = [];
    const ctx = await createTestCtx({
      onChange: (event) => {
        if (event.entity === "task" && event.action === "updated") taskEvents.push(event.id);
      },
    });
    const board = await createBoard(ctx, { name: "Chunked labels" });
    const label = await createLabel(ctx, board.id, { name: "Bulk" });
    await testDb(ctx).execute(sql`
      insert into tasks (workspace_id, id, title, number, board_id)
      select ${ctx.workspace.id}, 'chunk-' || g, 'Bulk ' || g, g, ${board.id} from generate_series(1, 510) g
    `);
    await testDb(ctx).execute(sql`
      insert into task_labels (workspace_id, task_id, label_id)
      select ${ctx.workspace.id}, 'chunk-' || g, ${label.id} from generate_series(1, 510) g
    `);
    await testDb(ctx).execute(sql`
      insert into labels (workspace_id, id, board_id, name, position)
      select ${ctx.workspace.id}, 'chunk-label-' || g, ${board.id}, 'Label ' || g, g from generate_series(1, 505) g
    `);
    const labelIds = Array.from({ length: 505 }, (_, index) => `chunk-label-${index + 1}`);
    expect(await validateLabelIds(ctx, board.id, labelIds)).toEqual(labelIds);
    await expect(validateLabelIds(ctx, board.id, [...labelIds, "missing-label"])).rejects.toMatchObject({
      code: "not_found",
    });

    taskEvents.length = 0;
    await deleteLabel(ctx, label.id);
    expect(taskEvents).toHaveLength(510);
    const remaining = await testDb(ctx).execute<{ n: number }>(
      sql`select count(*)::int as n from task_labels where label_id = ${label.id}`,
    );
    expect(remaining.rows[0]?.n).toBe(0);
  });

  it("adds and removes labels without replacing the others, logging from and to", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Label changes" });
    const [one, two] = [
      await createLabel(ctx, board.id, { name: "One" }),
      await createLabel(ctx, board.id, { name: "Two" }),
    ];
    const task = await createTask(ctx, { boardId: board.id, title: "Task", labelIds: [one.id] });
    const activityBefore = (await listActivity(ctx, { taskId: task.id, limit: 50 })).length;

    await updateTask(ctx, task.id, { addLabelIds: [two.id] });
    expect(await taskLabelIds(ctx, task.id)).toEqual([one.id, two.id].sort());
    await updateTask(ctx, task.id, { removeLabelIds: [one.id] });
    expect(await taskLabelIds(ctx, task.id)).toEqual([two.id]);

    const entries = (await listActivity(ctx, { taskId: task.id, limit: 50 })).slice(0, 2).reverse();
    expect(entries.map(({ action, details }) => [action, details?.from, details?.to])).toEqual([
      ["task.labels_set", [one.id], [one.id, two.id].sort()],
      ["task.labels_set", [one.id, two.id].sort(), [two.id]],
    ]);
    expect((await listActivity(ctx, { taskId: task.id, limit: 50 })).length).toBe(activityBefore + 2);
  });

  it("treats labelIds as replacement, ignores additions beside it, and applies removals last", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Label combinations" });
    const [one, two, three] = [
      await createLabel(ctx, board.id, { name: "One" }),
      await createLabel(ctx, board.id, { name: "Two" }),
      await createLabel(ctx, board.id, { name: "Three" }),
    ];
    const task = await createTask(ctx, { boardId: board.id, title: "Task", labelIds: [one.id] });

    await updateTask(ctx, task.id, { labelIds: [one.id, two.id], addLabelIds: [three.id] });
    expect(await taskLabelIds(ctx, task.id)).toEqual([one.id, two.id].sort());

    await updateTask(ctx, task.id, {
      labelIds: [one.id, two.id, three.id],
      removeLabelIds: [two.id],
    });
    expect(await taskLabelIds(ctx, task.id)).toEqual([one.id, three.id].sort());

    const activityBefore = (await listActivity(ctx, { taskId: task.id, limit: 50 })).length;
    await updateTask(ctx, task.id, { addLabelIds: [two.id], removeLabelIds: [two.id] });
    expect(await taskLabelIds(ctx, task.id)).toEqual([one.id, three.id].sort());
    expect((await listActivity(ctx, { taskId: task.id, limit: 50 })).length).toBe(activityBefore);
  });

  it("accepts the same add or remove patch again after its answer was lost", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Retried labels" });
    const label = await createLabel(ctx, board.id, { name: "One" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    const entries = async () =>
      (await listActivity(ctx, { taskId: task.id, limit: 50 })).filter(
        (entry) => entry.action === "task.labels_set",
      );

    const add = { addLabelIds: [label.id], expected: { labelIds: [] } };
    await updateTask(ctx, task.id, add);
    await updateTask(ctx, task.id, add);
    expect(await taskLabelIds(ctx, task.id)).toEqual([label.id]);
    expect(await entries()).toHaveLength(1);

    const remove = { removeLabelIds: [label.id], expected: { labelIds: [label.id] } };
    await updateTask(ctx, task.id, remove);
    await updateTask(ctx, task.id, remove);
    expect(await taskLabelIds(ctx, task.id)).toEqual([]);
    expect(await entries()).toHaveLength(2);
  });

  it("still refuses a retried label change when somebody changed labels since", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Changed labels" });
    const [one, two] = [
      await createLabel(ctx, board.id, { name: "One" }),
      await createLabel(ctx, board.id, { name: "Two" }),
    ];

    const adding = await createTask(ctx, { boardId: board.id, title: "Adding" });
    const add = { addLabelIds: [one.id], expected: { labelIds: [] } };
    await updateTask(ctx, adding.id, add);
    await updateTask(ctx, adding.id, { addLabelIds: [two.id] });
    await expectError(async () => await updateTask(ctx, adding.id, add), "stale_write");
    expect(await taskLabelIds(ctx, adding.id)).toEqual([one.id, two.id].sort());

    const removing = await createTask(ctx, { boardId: board.id, title: "Removing", labelIds: [one.id] });
    const remove = { removeLabelIds: [one.id], expected: { labelIds: [one.id] } };
    await updateTask(ctx, removing.id, remove);
    await updateTask(ctx, removing.id, { addLabelIds: [two.id] });
    await expectError(async () => await updateTask(ctx, removing.id, remove), "stale_write");
    expect(await taskLabelIds(ctx, removing.id)).toEqual([two.id]);
  });

  it("changes nothing and logs nothing when labels are already there or absent", async () => {
    const events: unknown[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event) });
    const board = await createBoard(ctx, { name: "No label changes" });
    const [label, gone] = [
      await createLabel(ctx, board.id, { name: "There" }),
      await createLabel(ctx, board.id, { name: "Gone" }),
    ];
    const task = await createTask(ctx, { boardId: board.id, title: "Task", labelIds: [label.id] });
    await deleteLabel(ctx, gone.id);
    const before = await taskLabelIds(ctx, task.id);
    const view = (await listActivity(ctx, { taskId: task.id, limit: 50 })).length;
    events.length = 0;

    await updateTask(ctx, task.id, { addLabelIds: [label.id] });
    await updateTask(ctx, task.id, { removeLabelIds: [gone.id] });
    await updateTask(ctx, task.id, { removeLabelIds: ["never-there"] });

    expect(await taskLabelIds(ctx, task.id)).toEqual(before);
    expect(events).toEqual([]);
    expect((await listActivity(ctx, { taskId: task.id, limit: 50 })).length).toBe(view);
  });

  it("refuses a label from another board and saves nothing with it", async () => {
    const events: unknown[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event) });
    const [board, other] = [
      await createBoard(ctx, { name: "Own" }),
      await createBoard(ctx, { name: "Other" }),
    ];
    const [own, foreign] = [
      await createLabel(ctx, board.id, { name: "Own" }),
      await createLabel(ctx, other.id, { name: "Foreign" }),
    ];
    const task = await createTask(ctx, { boardId: board.id, title: "Task", labelIds: [own.id] });
    const activityBefore = (await listActivity(ctx, { taskId: task.id, limit: 50 })).length;
    events.length = 0;

    await expectError(
      async () => await updateTask(ctx, task.id, { title: "Changed", addLabelIds: [foreign.id] }),
      "invalid",
    );
    expect((await getTask(ctx, task.id))?.title).toBe("Task");
    expect(await taskLabelIds(ctx, task.id)).toEqual([own.id]);
    expect(events).toEqual([]);
    expect((await listActivity(ctx, { taskId: task.id, limit: 50 })).length).toBe(activityBefore);
  });

  it("refuses a result with more labels than a task can have", async () => {
    const ctx = await createTestCtx();
    const board = await createBoard(ctx, { name: "Too many labels" });
    const ids = Array.from({ length: 201 }, (_, index) => `limit-label-${index + 1}`);
    const nowIso = ctx.now().toISOString();
    await ctx.ws.insert(schema.labels).values(
      ids.map((id, index) => ({
        id,
        boardId: board.id,
        name: `Label ${index + 1}`,
        position: index + 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      })),
    );
    const task = await createTask(ctx, {
      boardId: board.id,
      title: "Full",
      labelIds: ids.slice(0, 200),
    });
    await expectError(
      async () => await updateTask(ctx, task.id, { addLabelIds: [ids[200] as string] }),
      "invalid",
    );
    expect(await taskLabelIds(ctx, task.id)).toHaveLength(200);
  });

  it("deletes a label from tasks in creation order", async () => {
    const events: { entity: string; id: string; action: string }[] = [];
    const ctx = await createTestCtx({ onChange: (event) => events.push(event) });
    const board = await createBoard(ctx, { name: "Delete label order" });
    const label = await createLabel(ctx, board.id, { name: "Gone" });
    const tasks = [];
    for (const title of ["One", "Two", "Three", "Four"]) {
      tasks.push(await createTask(ctx, { boardId: board.id, title }));
    }
    for (const task of tasks) await setTaskLabels(ctx, task.id, [label.id]);
    const createdAt = [
      "2026-01-01T00:00:04.000Z",
      "2026-01-01T00:00:01.000Z",
      "2026-01-01T00:00:03.000Z",
      "2026-01-01T00:00:02.000Z",
    ];
    for (const [index, task] of tasks.entries()) {
      await ctx.ws
        .update(schema.tasks)
        .set({ createdAt: must(createdAt[index]) })
        .where(eq(schema.tasks.id, task.id));
    }
    const expected = [must(tasks[1]).id, must(tasks[3]).id, must(tasks[2]).id, must(tasks[0]).id];
    events.length = 0;
    await deleteLabel(ctx, label.id);
    expect(
      events
        .filter((event) => event.entity === "task" && event.action === "updated")
        .map((event) => event.id),
    ).toEqual(expected);
  });
});

describe("comments", () => {
  it("creates, pages, edits as author, soft deletes and restores", async () => {
    const ctx = await createTestCtx({ actor: "alice" });
    const board = await createBoard(ctx, { name: "Comments" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    const first = await createComment(ctx, task.id, "  hello  ");
    expect(first.body).toBe("hello");
    expect(first.authorLabel).toBe("alice");
    const second = await createComment(ctx, task.id, "second");

    expect(await countComments(ctx, task.id)).toBe(2);
    expect((await listComments(ctx, task.id)).map((c) => c.body)).toEqual(["hello", "second"]);
    expect((await listComments(ctx, task.id, { limit: 1, offset: 1 })).map((c) => c.body)).toEqual([
      "second",
    ]);

    const other = { ...ctx, actor: "token:helper" };
    await expectError(async () => await updateComment(other, first.id, "hijack"), "forbidden");
    expect((await updateComment(ctx, first.id, "edited")).body).toBe("edited");

    await deleteComment(ctx, second.id);
    expect(await countComments(ctx, task.id)).toBe(1);
    const trash = await listTrash(ctx);
    expect(trash.items[0]).toMatchObject({ type: "comment", id: second.id, label: "second" });
    await restoreComment(ctx, second.id);
    expect(await countComments(ctx, task.id)).toBe(2);
    expect((await listComments(ctx, task.id)).map((c) => c.body)).toEqual(["edited", "second"]);
  });

  it("lets the owner edit old comments after a username change but never a token", async () => {
    const ctx = await createTestCtx({ actor: "alice" });
    const board = await createBoard(ctx, { name: "Comment authors" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    const ownerComment = await createComment(ctx, task.id, "Original");
    const renamed = { ...ctx, actor: "alicia" };
    expect((await updateComment(renamed, ownerComment.id, "Edited after rename")).body).toBe(
      "Edited after rename",
    );

    const token = { ...ctx, actor: "token:helper" };
    await expectError(async () => await updateComment(token, ownerComment.id, "Hijack"), "forbidden");
    const agentComment = await createComment(token, task.id, "Agent note");
    await expectError(async () => await updateComment(ctx, agentComment.id, "Owner edit"), "forbidden");
    expect((await updateComment(token, agentComment.id, "Agent edit")).body).toBe("Agent edit");
  });

  it("guards comment edits with expected body values and reports stale writes without side effects", async () => {
    const events: unknown[] = [];
    const ctx = await createTestCtx({ actor: "alice", onChange: (event) => events.push(event) });
    const board = await createBoard(ctx, { name: "Comment conflicts" });
    const task = await createTask(ctx, { boardId: board.id, title: "Task" });
    const comment = await createComment(ctx, task.id, "Started");

    // Matching expected succeeds.
    const updated = await updateComment(ctx, comment.id, {
      body: "Mine",
      expected: { body: "Started" },
    });
    expect(updated.body).toBe("Mine");

    // Mismatching expected changes nothing, emits no event and records no activity.
    const eventsBefore = events.length;
    const activityBefore = (await listActivity(ctx, { taskId: task.id, limit: 50 })).length;
    let stale: ServiceError | undefined;
    try {
      await updateComment(ctx, comment.id, { body: "Theirs", expected: { body: "Started" } });
    } catch (err) {
      stale = err as ServiceError;
    }
    expect(stale).toBeInstanceOf(ServiceError);
    expect(stale?.code).toBe("stale_write");
    expect(stale?.details?.comment).toMatchObject({ id: comment.id, body: "Mine" });
    expect((await listComments(ctx, task.id)).map((c) => c.body)).toEqual(["Mine"]);
    expect(events.length).toBe(eventsBefore);
    expect((await listActivity(ctx, { taskId: task.id, limit: 50 })).length).toBe(activityBefore);

    // Saving the stored text is not a conflict even with a stale expected value.
    expect((await updateComment(ctx, comment.id, { body: "Mine", expected: { body: "Started" } })).body).toBe(
      "Mine",
    );
    // The older string-plus-options service form works too.
    expect((await updateComment(ctx, comment.id, "Later", { expected: { body: "Mine" } })).body).toBe(
      "Later",
    );
    // Omitting expected keeps the old behaviour.
    expect((await updateComment(ctx, comment.id, "Unguarded")).body).toBe("Unguarded");
  });

  it("validates, stores and returns suggested answers on questions", async () => {
    const ctx = await createTestCtx({ actor: "alice" });
    const board = await createBoard(ctx, { name: "Suggestions" });
    const task = await createTask(ctx, { boardId: board.id, title: "Pricing" });
    const agent = { ...ctx, actor: "token:Claude" };
    const bad = async (suggestedAnswers: string[], needsAnswer = true) =>
      await expectError(
        async () => await createComment(agent, task.id, "Which price?", { needsAnswer, suggestedAnswers }),
        "invalid",
      );
    await bad([]);
    await bad(["one", "two", "three", "four", "five"]);
    await bad(["  "]);
    await bad(["a".repeat(81)]);
    await bad(["one\ntwo"]);
    await bad(["one", " one "]);
    await expectError(
      async () => await createComment(agent, task.id, "Which price?", { suggestedAnswers: ["€49"] }),
      "invalid",
    );

    const question = await createComment(agent, task.id, "Which price?", {
      needsAnswer: true,
      suggestedAnswers: [" €49 ", "€99"],
    });
    expect(question.suggestedAnswers).toEqual(["€49", "€99"]);
    expect((await listComments(ctx, task.id)).at(-1)?.suggestedAnswers).toEqual(["€49", "€99"]);
    const home = await homeTaskGroups(ctx);
    expect(home.needsYou.find((item) => item.comment.id === question.id)?.comment.suggestedAnswers).toEqual([
      "€49",
      "€99",
    ]);
    const plain = await createComment(agent, task.id, "No hints");
    expect(plain.suggestedAnswers).toBeNull();
    const raw = await testDb(ctx).execute<{ is_null: boolean }>(
      sql`select suggested_answers is null as is_null from task_comments where id = ${plain.id}`,
    );
    expect(raw.rows[0]?.is_null).toBe(true);
  });

  it("reopens a question when its answer is deleted and closes it again on restore", async () => {
    let now = new Date("2026-12-23T10:00:00.000Z");
    const tick = () => {
      now = new Date(now.getTime() + 1000);
    };
    const ctx = await createTestCtx({ actor: "alice", now: () => now });
    const board = await createBoard(ctx, { name: "Undo answers" });
    const task = await createTask(ctx, { boardId: board.id, title: "Pick" });
    const agent = { ...ctx, actor: "token:Claude" };
    const question = await createComment(agent, task.id, "Which one?", { needsAnswer: true });
    tick();
    const answer = await createComment(ctx, task.id, "This one");
    const answered = async () =>
      (await listComments(ctx, task.id)).find((item) => item.id === question.id)?.answeredAt;
    expect(await answered()).toBe(answer.createdAt);

    await deleteComment(ctx, answer.id);
    expect(await answered()).toBeNull();
    await restoreComment(ctx, answer.id);
    expect(await answered()).toBe(answer.createdAt);

    tick();
    const later = await createComment(ctx, task.id, "Actually that one");
    await deleteComment(ctx, answer.id);
    expect(await answered()).toBe(later.createdAt);
    await deleteComment(ctx, later.id);
    expect(await answered()).toBeNull();
    await restoreComment(ctx, answer.id);
    expect(await answered()).toBe(answer.createdAt);

    await deleteComment(ctx, answer.id);
    expect(await answered()).toBeNull();
    await restoreBatch(
      ctx,
      (await listTrash(ctx)).items.find((item) => item.id === answer.id)?.batchId ?? "",
    );
    expect(await answered()).toBe(answer.createdAt);
  });

  it("keeps two accounts' comments and same-named agents apart", async () => {
    const alex = await createTestCtx({ actor: "alex" });
    const blair = await createTestCtx({ db: testDb(alex), actor: "blair" });
    expect(alex.userId).not.toBe(blair.userId);
    const board = await createBoard(alex, { name: "Two people" });
    const task = await createTask(alex, { boardId: board.id, title: "Shared" });

    const alexComment = await createComment(alex, task.id, "From alex");
    const blairComment = await createComment(blair, task.id, "From blair");
    expect(alexComment.authorUserId).toBe(alex.userId);
    expect(blairComment.authorUserId).toBe(blair.userId);
    await expectError(async () => await updateComment(blair, alexComment.id, "hijack"), "forbidden");
    await expectError(async () => await updateComment(alex, blairComment.id, "hijack"), "forbidden");
    expect((await updateComment(alex, alexComment.id, "Alex edited")).body).toBe("Alex edited");

    const agentAlex = { ...alex, actor: "token:helper" };
    const agentBlair = { ...blair, actor: "token:helper" };
    const question = await createComment(agentAlex, task.id, "Which one?", { needsAnswer: true });
    const otherAgentComment = await createComment(agentBlair, task.id, "Other owner's agent");
    expect(question.authorUserId).toBe(alex.userId);
    expect(otherAgentComment.authorUserId).toBe(blair.userId);

    await expectError(async () => await updateComment(agentBlair, question.id, "hijack"), "forbidden");
    await expectError(
      async () => await updateComment(agentAlex, otherAgentComment.id, "hijack"),
      "forbidden",
    );
    expect((await updateComment(agentAlex, question.id, "Which one now?")).body).toBe("Which one now?");

    // A new key with the same name for the same owner is the same agent.
    const replacement = { ...alex, actor: "token:helper" };
    expect((await listOpenQuestions(replacement, [task.id])).map((item) => item.id)).toContain(question.id);

    const answer = await createComment(blair, task.id, "The blue one");
    const digestAlex = (
      await agentQuestionDigests(agentAlex, [task.id], agentAlex.actor, agentAlex.userId)
    ).get(task.id);
    const digestBlair = (
      await agentQuestionDigests(agentBlair, [task.id], agentBlair.actor, agentBlair.userId)
    ).get(task.id);
    const digestReplacement = (
      await agentQuestionDigests(replacement, [task.id], replacement.actor, replacement.userId)
    ).get(task.id);
    expect(digestAlex?.answers.map((comment) => comment.id)).toEqual([answer.id]);
    expect(digestReplacement?.answers.map((comment) => comment.id)).toEqual([answer.id]);
    expect(digestBlair?.answers).toEqual([]);
    expect(
      (await listTasks(agentAlex, { boardId: board.id, answered: true })).tasks.map((item) => item.id),
    ).toEqual([task.id]);
    expect((await listTasks(agentBlair, { boardId: board.id, answered: true })).tasks).toEqual([]);
  });

  it("deletes comments by writer, own agent, or a session above the author's role", async () => {
    const member = await createTestCtx({ actor: "alex" });
    const otherMember = await createTestCtx({ db: testDb(member), actor: "blair" });
    const admin = await createTestCtx({ db: testDb(member), actor: "admin", role: "admin" });
    const otherAdmin = await createTestCtx({ db: testDb(member), actor: "other-admin", role: "admin" });
    const owner = await createTestCtx({ db: testDb(member), actor: "owner", role: "owner" });
    const agentAlex = { ...member, actor: "token:helper", role: null };
    const agentAlexOtherLabel = { ...member, actor: "token:other", role: null };
    const agentOtherMemberSameLabel = { ...otherMember, actor: "token:helper", role: null };
    const board = await createBoard(member, { name: "Delete rules" });
    const task = await createTask(member, { boardId: board.id, title: "Comments" });

    const memberComment = await createComment(member, task.id, "Member wrote");
    await expectError(async () => await deleteComment(otherMember, memberComment.id), "forbidden");
    await expectError(async () => await deleteComment(agentAlex, memberComment.id), "forbidden");
    await expect(deleteComment(otherMember, memberComment.id)).rejects.toMatchObject({
      code: "forbidden",
      message: "You can only delete your own comments.",
    });
    expect(await deleteComment(admin, memberComment.id)).toBe(true);

    const ownComment = await createComment(member, task.id, "Own comment");
    expect(await deleteComment(member, ownComment.id)).toBe(true);

    const adminComment = await createComment(admin, task.id, "Admin wrote");
    await expectError(async () => await deleteComment(otherAdmin, adminComment.id), "forbidden");
    expect(await deleteComment(admin, adminComment.id)).toBe(true);
    const otherAdminComment = await createComment(otherAdmin, task.id, "Other admin wrote");
    await expectError(async () => await deleteComment(admin, otherAdminComment.id), "forbidden");
    expect(await deleteComment(owner, otherAdminComment.id)).toBe(true);

    const ownerComment = await createComment(owner, task.id, "Owner wrote");
    await expectError(async () => await deleteComment(admin, ownerComment.id), "forbidden");
    expect(await deleteComment(owner, ownerComment.id)).toBe(true);

    const memberAgentComment = await createComment(agentAlex, task.id, "Member agent wrote");
    await expectError(async () => await deleteComment(otherMember, memberAgentComment.id), "forbidden");
    expect(await deleteComment(member, memberAgentComment.id)).toBe(true);
    const adminCanDeleteMemberAgent = await createComment(agentAlex, task.id, "Member agent again");
    expect(await deleteComment(admin, adminCanDeleteMemberAgent.id)).toBe(true);
    const ownerCanDeleteAgent = await createComment(agentOtherMemberSameLabel, task.id, "Other agent");
    expect(await deleteComment(owner, ownerCanDeleteAgent.id)).toBe(true);

    const agentComment = await createComment(agentAlex, task.id, "Agent wrote");
    expect(await deleteComment(agentAlex, agentComment.id)).toBe(true);
    const otherLabelComment = await createComment(agentAlex, task.id, "Other label");
    await expectError(
      async () => await deleteComment(agentAlexOtherLabel, otherLabelComment.id),
      "forbidden",
    );
    expect(await deleteComment(agentAlex, otherLabelComment.id)).toBe(true);
    const sharedLabelComment = await createComment(agentAlex, task.id, "Shared label");
    await expectError(
      async () => await deleteComment(agentOtherMemberSameLabel, sharedLabelComment.id),
      "forbidden",
    );
    expect(await deleteComment(agentAlex, sharedLabelComment.id)).toBe(true);
  });
});
