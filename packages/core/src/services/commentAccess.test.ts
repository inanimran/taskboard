import { useTestDb } from "@taskboard/database/testing";
import { describe, expect, it } from "vitest";
import {
  createBoard,
  createComment,
  createTask,
  deleteComment,
  deleteTask,
  listComments,
  restoreComment,
  restoreTask,
} from "../index";
import { createTestCtx } from "../testing";

describe("comment restore permission", () => {
  it("allows restoring a single comment only for whoever may delete it, while task restore keeps comments", async () => {
    const { db } = await useTestDb();
    const owner = await createTestCtx({ db, actor: "owner", role: "owner" });
    const member = await createTestCtx({ db, actor: "member", role: "member" });
    const other = await createTestCtx({ db, actor: "other", role: "member" });
    const board = await createBoard(owner, { name: "Restore comments" });
    const task = await createTask(owner, { boardId: board.id, title: "Task" });

    const first = await createComment(member, task.id, "Member comment");
    expect(await deleteComment(owner, first.id)).toBe(true);
    await expect(restoreComment(other, first.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await restoreComment(member, first.id)).restored.comment).toBe(1);

    const second = await createComment(member, task.id, "Second member comment");
    expect(await deleteComment(member, second.id)).toBe(true);
    await expect(restoreComment(other, second.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await restoreComment(owner, second.id)).restored.comment).toBe(1);

    const third = await createComment(member, task.id, "Kept with task");
    expect(await deleteTask(owner, task.id)).toBe(true);
    expect((await restoreTask(member, task.id)).restored.task).toBe(1);
    expect((await listComments(member, task.id)).map((comment) => comment.id)).toContain(third.id);
  });
});
