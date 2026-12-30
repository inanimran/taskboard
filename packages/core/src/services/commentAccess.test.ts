import * as schema from "@taskboard/database/schema";
import { useTestDb } from "@taskboard/database/testing";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { tx } from "../ctx";
import {
  createBoard,
  createComment,
  createTask,
  deleteComment,
  deleteTask,
  listComments,
  listTrash,
  restoreComment,
  restoreTask,
} from "../index";
import { createTestCtx, testDb } from "../testing";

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
    await expect(restoreComment(member, first.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await restoreComment(owner, first.id)).restored.comment).toBe(1);

    const second = await createComment(member, task.id, "Second member comment");
    expect(await deleteComment(member, second.id)).toBe(true);
    await expect(restoreComment(other, second.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await restoreComment(member, second.id)).restored.comment).toBe(1);

    const third = await createComment(member, task.id, "Kept with task");
    expect(await deleteTask(owner, task.id)).toBe(true);
    expect((await restoreTask(member, task.id)).restored.task).toBe(1);
    expect((await listComments(member, task.id)).map((comment) => comment.id)).toContain(third.id);
  });

  it("keeps disabled members' and their agents' comments manageable while refusing disabled actors", async () => {
    const { db } = await useTestDb();
    const owner = await createTestCtx({ db, actor: "owner", role: "owner" });
    const member = await createTestCtx({ db, actor: "member", role: "member" });
    const other = await createTestCtx({ db, actor: "other", role: "member" });
    const agent = { ...member, actor: "token:helper", role: null };
    const board = await createBoard(owner, { name: "Disabled comments" });
    const task = await createTask(owner, { boardId: board.id, title: "Task" });

    const byMember = await createComment(member, task.id, "By member");
    const byAgent = await createComment(agent, task.id, "By member's agent");
    if (!member.userId) throw new Error("member has no account id");
    await db
      .update(schema.users)
      .set({ disabledAt: new Date().toISOString() })
      .where(eq(schema.users.id, member.userId));

    // A disabled member can no longer delete even their own or their own agent's comment.
    await expect(deleteComment(member, byMember.id)).rejects.toMatchObject({ code: "unauthorized" });
    await expect(deleteComment(member, byAgent.id)).rejects.toMatchObject({ code: "unauthorized" });

    // Managers can still delete and restore them because the author's role still counts.
    expect(await deleteComment(owner, byMember.id)).toBe(true);
    await expect(restoreComment(other, byMember.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await restoreComment(owner, byMember.id)).restored.comment).toBe(1);

    expect(await deleteComment(owner, byAgent.id)).toBe(true);
    await expect(restoreComment(member, byAgent.id)).rejects.toMatchObject({ code: "unauthorized" });
    expect((await restoreComment(owner, byAgent.id)).restored.comment).toBe(1);
  });

  it("lists whether each trashed comment can be restored with the same rule", async () => {
    const { db } = await useTestDb();
    const owner = await createTestCtx({ db, actor: "owner", role: "owner" });
    const member = await createTestCtx({ db, actor: "member", role: "member" });
    const other = await createTestCtx({ db, actor: "other", role: "member" });
    const board = await createBoard(owner, { name: "Trash permissions" });
    const task = await createTask(owner, { boardId: board.id, title: "Task" });

    const own = await createComment(member, task.id, "Writer deletes");
    await deleteComment(member, own.id);
    expect((await listTrash(member)).items[0]).toMatchObject({
      type: "comment",
      id: own.id,
      canRestore: true,
    });
    expect((await listTrash(other)).items[0]).toMatchObject({
      type: "comment",
      id: own.id,
      canRestore: false,
    });
    expect((await listTrash(owner)).items[0]).toMatchObject({
      type: "comment",
      id: own.id,
      canRestore: true,
    });
    await restoreComment(member, own.id);

    const managed = await createComment(member, task.id, "Manager deletes");
    await deleteComment(owner, managed.id);
    expect((await listTrash(member)).items[0]).toMatchObject({
      type: "comment",
      id: managed.id,
      canRestore: false,
    });
    expect((await listTrash(owner)).items[0]).toMatchObject({
      type: "comment",
      id: managed.id,
      canRestore: true,
    });
    expect((await listTrash(member, { type: "task" })).items).toEqual([]);
  });

  it("lets the writer restore only after their own deletion, and managers after a manager's deletion", async () => {
    const { db } = await useTestDb();
    const owner = await createTestCtx({ db, actor: "owner", role: "owner" });
    const member = await createTestCtx({ db, actor: "member", role: "member" });
    const other = await createTestCtx({ db, actor: "other", role: "member" });
    const agent = { ...member, actor: "token:helper", role: null };
    const board = await createBoard(owner, { name: "Restore matrix" });
    const task = await createTask(owner, { boardId: board.id, title: "Task" });

    const writerDeleted = await createComment(member, task.id, "Writer deleted");
    expect(await deleteComment(member, writerDeleted.id)).toBe(true);
    await expect(restoreComment(other, writerDeleted.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await restoreComment(member, writerDeleted.id)).restored.comment).toBe(1);

    const writerDeletedManagerRestores = await createComment(
      member,
      task.id,
      "Writer deleted, manager restores",
    );
    expect(await deleteComment(member, writerDeletedManagerRestores.id)).toBe(true);
    expect((await restoreComment(owner, writerDeletedManagerRestores.id)).restored.comment).toBe(1);

    const agentDeleted = await createComment(agent, task.id, "Agent deleted");
    expect(await deleteComment(agent, agentDeleted.id)).toBe(true);
    await expect(restoreComment(other, agentDeleted.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await restoreComment(agent, agentDeleted.id)).restored.comment).toBe(1);

    const managerDeleted = await createComment(member, task.id, "Manager deleted");
    expect(await deleteComment(owner, managerDeleted.id)).toBe(true);
    await expect(restoreComment(member, managerDeleted.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(restoreComment(other, managerDeleted.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(restoreComment(agent, managerDeleted.id)).rejects.toMatchObject({ code: "forbidden" });
    expect((await restoreComment(owner, managerDeleted.id)).restored.comment).toBe(1);

    const agentWrittenManagerDeleted = await createComment(agent, task.id, "Agent written, manager deleted");
    expect(await deleteComment(owner, agentWrittenManagerDeleted.id)).toBe(true);
    await expect(restoreComment(member, agentWrittenManagerDeleted.id)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(restoreComment(agent, agentWrittenManagerDeleted.id)).rejects.toMatchObject({
      code: "forbidden",
    });
    expect((await restoreComment(owner, agentWrittenManagerDeleted.id)).restored.comment).toBe(1);
  });

  it("reads the accounts once for a page of the trash, however many comments are in it", async () => {
    const { db } = await useTestDb();
    const owner = await createTestCtx({ db, actor: "owner", role: "owner" });
    const member = await createTestCtx({ db, actor: "member", role: "member" });
    const board = await createBoard(owner, { name: "Full trash" });
    const task = await createTask(owner, { boardId: board.id, title: "Task" });
    for (let i = 0; i < 6; i += 1) {
      const comment = await createComment(i % 2 ? member : owner, task.id, `Comment ${i}`);
      await deleteComment(i % 2 ? member : owner, comment.id);
    }
    const all = await listTrash(member);
    expect(all.items.filter((item) => item.canRestore)).toHaveLength(3);

    await tx(member, async (ctx) => {
      const select = vi.spyOn(testDb(ctx), "select");
      const page = await listTrash(ctx, { limit: 4, offset: 1 });
      expect(page).toEqual({ items: all.items.slice(1, 5), total: 6 });
      // One for each of the four kinds of trash, my role, the writers' roles, their tasks and the boards.
      expect(select).toHaveBeenCalledTimes(8);
    });
  });
});
