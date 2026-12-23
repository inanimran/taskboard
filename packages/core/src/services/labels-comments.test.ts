import { describe, expect, it } from "vitest";
import {
  countComments,
  createBoard,
  createComment,
  createTask,
  createTestCtx,
  deleteComment,
  homeTaskGroups,
  listActivity,
  listComments,
  listTrash,
  restoreBatch,
  restoreComment,
  ServiceError,
  updateComment,
} from "../index";

function expectError(fn: () => unknown, code: string): void {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceError);
    expect((error as ServiceError).code).toBe(code);
    return;
  }
  throw new Error(`expected ServiceError ${code}`);
}

describe("comments", () => {
  it("creates, pages, edits as author, soft deletes and restores", () => {
    const ctx = createTestCtx({ actor: "alice" });
    const board = createBoard(ctx, { name: "Comments" });
    const task = createTask(ctx, { boardId: board.id, title: "Task" });
    const first = createComment(ctx, task.id, "  hello  ");
    expect(first.body).toBe("hello");
    expect(first.authorLabel).toBe("alice");
    const second = createComment(ctx, task.id, "second");

    expect(countComments(ctx, task.id)).toBe(2);
    expect(listComments(ctx, task.id).map((c) => c.body)).toEqual(["hello", "second"]);
    expect(listComments(ctx, task.id, { limit: 1, offset: 1 }).map((c) => c.body)).toEqual(["second"]);

    const other = { ...ctx, actor: "token:helper" };
    expectError(() => updateComment(other, first.id, "hijack"), "forbidden");
    expect(updateComment(ctx, first.id, "edited").body).toBe("edited");

    deleteComment(ctx, second.id);
    expect(countComments(ctx, task.id)).toBe(1);
    const trash = listTrash(ctx);
    expect(trash.items[0]).toMatchObject({ type: "comment", id: second.id, label: "second" });
    restoreComment(ctx, second.id);
    expect(countComments(ctx, task.id)).toBe(2);
    expect(listComments(ctx, task.id).map((c) => c.body)).toEqual(["edited", "second"]);
  });

  it("lets the owner edit old comments after a username change but never a token", () => {
    const ctx = createTestCtx({ actor: "alice" });
    const board = createBoard(ctx, { name: "Comment authors" });
    const task = createTask(ctx, { boardId: board.id, title: "Task" });
    const ownerComment = createComment(ctx, task.id, "Original");
    const renamed = { ...ctx, actor: "alicia" };
    expect(updateComment(renamed, ownerComment.id, "Edited after rename").body).toBe("Edited after rename");

    const token = { ...ctx, actor: "token:helper" };
    expectError(() => updateComment(token, ownerComment.id, "Hijack"), "forbidden");
    const agentComment = createComment(token, task.id, "Agent note");
    expectError(() => updateComment(ctx, agentComment.id, "Owner edit"), "forbidden");
    expect(updateComment(token, agentComment.id, "Agent edit").body).toBe("Agent edit");
  });

  it("guards comment edits with expected body values and reports stale writes without side effects", () => {
    const events: unknown[] = [];
    const ctx = createTestCtx({ actor: "alice", onChange: (event) => events.push(event) });
    const board = createBoard(ctx, { name: "Comment conflicts" });
    const task = createTask(ctx, { boardId: board.id, title: "Task" });
    const comment = createComment(ctx, task.id, "Started");

    // Matching expected succeeds.
    const updated = updateComment(ctx, comment.id, {
      body: "Mine",
      expected: { body: "Started" },
    });
    expect(updated.body).toBe("Mine");

    // Mismatching expected changes nothing, emits no event and records no activity.
    const eventsBefore = events.length;
    const activityBefore = listActivity(ctx, { taskId: task.id, limit: 50 }).length;
    let stale: ServiceError | undefined;
    try {
      updateComment(ctx, comment.id, { body: "Theirs", expected: { body: "Started" } });
    } catch (err) {
      stale = err as ServiceError;
    }
    expect(stale).toBeInstanceOf(ServiceError);
    expect(stale?.code).toBe("stale_write");
    expect(stale?.details?.comment).toMatchObject({ id: comment.id, body: "Mine" });
    expect(listComments(ctx, task.id).map((c) => c.body)).toEqual(["Mine"]);
    expect(events.length).toBe(eventsBefore);
    expect(listActivity(ctx, { taskId: task.id, limit: 50 }).length).toBe(activityBefore);

    // Saving the stored text is not a conflict even with a stale expected value.
    expect(updateComment(ctx, comment.id, { body: "Mine", expected: { body: "Started" } }).body).toBe("Mine");
    // The older string-plus-options service form works too.
    expect(updateComment(ctx, comment.id, "Later", { expected: { body: "Mine" } }).body).toBe("Later");
    // Omitting expected keeps the old behaviour.
    expect(updateComment(ctx, comment.id, "Unguarded").body).toBe("Unguarded");
  });

  it("validates, stores and returns suggested answers on questions", () => {
    const ctx = createTestCtx({ actor: "alice" });
    const board = createBoard(ctx, { name: "Suggestions" });
    const task = createTask(ctx, { boardId: board.id, title: "Pricing" });
    const agent = { ...ctx, actor: "token:Claude" };
    const bad = (suggestedAnswers: string[], needsAnswer = true) =>
      expectError(
        () => createComment(agent, task.id, "Which price?", { needsAnswer, suggestedAnswers }),
        "invalid",
      );
    bad([]);
    bad(["one", "two", "three", "four", "five"]);
    bad(["  "]);
    bad(["a".repeat(81)]);
    bad(["one\ntwo"]);
    bad(["one", " one "]);
    expectError(
      () => createComment(agent, task.id, "Which price?", { suggestedAnswers: ["€49"] }),
      "invalid",
    );

    const question = createComment(agent, task.id, "Which price?", {
      needsAnswer: true,
      suggestedAnswers: [" €49 ", "€99"],
    });
    expect(question.suggestedAnswers).toEqual(["€49", "€99"]);
    expect(listComments(ctx, task.id).at(-1)?.suggestedAnswers).toEqual(["€49", "€99"]);
    const home = homeTaskGroups(ctx);
    expect(home.needsYou.find((item) => item.comment.id === question.id)?.comment.suggestedAnswers).toEqual([
      "€49",
      "€99",
    ]);
    const plain = createComment(agent, task.id, "No hints");
    expect(plain.suggestedAnswers).toBeNull();
  });

  it("reopens a question when its answer is deleted and closes it again on restore", () => {
    let now = new Date("2026-12-23T10:00:00.000Z");
    const tick = () => {
      now = new Date(now.getTime() + 1000);
    };
    const ctx = createTestCtx({ actor: "alice", now: () => now });
    const board = createBoard(ctx, { name: "Undo answers" });
    const task = createTask(ctx, { boardId: board.id, title: "Pick" });
    const agent = { ...ctx, actor: "token:Claude" };
    const question = createComment(agent, task.id, "Which one?", { needsAnswer: true });
    tick();
    const answer = createComment(ctx, task.id, "This one");
    const answered = () => listComments(ctx, task.id).find((item) => item.id === question.id)?.answeredAt;
    expect(answered()).toBe(answer.createdAt);

    deleteComment(ctx, answer.id);
    expect(answered()).toBeNull();
    restoreComment(ctx, answer.id);
    expect(answered()).toBe(answer.createdAt);

    tick();
    const later = createComment(ctx, task.id, "Actually that one");
    deleteComment(ctx, answer.id);
    expect(answered()).toBe(later.createdAt);
    deleteComment(ctx, later.id);
    expect(answered()).toBeNull();
    restoreComment(ctx, answer.id);
    expect(answered()).toBe(answer.createdAt);

    deleteComment(ctx, answer.id);
    expect(answered()).toBeNull();
    restoreBatch(ctx, listTrash(ctx).items.find((item) => item.id === answer.id)?.batchId ?? "");
    expect(answered()).toBe(answer.createdAt);
  });
});
