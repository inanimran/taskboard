import * as schema from "@taskboard/database/schema";
import { workspaceMembers } from "@taskboard/database/schema";
import { ensureTestWorkspace, useTestDb } from "@taskboard/database/testing";
import { and, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { accountsDb, createCtx, tx } from "./ctx";
import { createTestCtx } from "./testing";
import { serverDb, type WorkspaceDb, workspaceDb } from "./workspaceDb";

const { boards, labels, tasks, users, workspaces } = schema;

/** Two workspaces with the same board, label and task ids. */
async function setup() {
  const { db } = await useTestDb();
  const of: Record<string, WorkspaceDb> = {};
  for (const id of ["a", "b"]) {
    await ensureTestWorkspace(db, { id, slug: id });
    const ws = workspaceDb(db, id);
    await ws.insert(boards).values({ id: "board", name: `Board ${id}`, key: "WEB" });
    await ws.insert(labels).values({ id: "label", boardId: "board", name: `Label ${id}` });
    await ws.insert(tasks).values([
      { id: "one", number: 1, boardId: "board", title: `One ${id}` },
      { id: "two", number: 2, boardId: "board", title: `Two ${id}`, parentTaskId: "one" },
    ]);
    of[id] = ws;
  }
  const titles = async () =>
    (await db.select().from(tasks).orderBy(tasks.workspaceId, tasks.id)).map((task) => task.title);
  return { db, a: of.a as WorkspaceDb, b: of.b as WorkspaceDb, titles };
}

describe("the guard", () => {
  it("limits every select to the workspace, whatever the condition", async () => {
    const { a } = await setup();
    const title = { title: tasks.title };
    expect(await a.select(title).from(tasks)).toHaveLength(2);
    expect(await a.select(title).from(tasks).where(undefined)).toHaveLength(2);
    expect(await a.select(title).from(tasks).where(eq(tasks.id, "one"))).toEqual([{ title: "One a" }]);
    // An `or` in raw SQL must not reach past the workspace.
    expect(await a.select(title).from(tasks).where(sql`false or true`)).toHaveLength(2);
    expect(await a.selectDistinct({ board: tasks.boardId }).from(tasks)).toHaveLength(1);
    expect(await a.select().from(workspaces)).toMatchObject([{ id: "a" }]);
  });

  it("limits joined tables too, also under another name", async () => {
    const { a } = await setup();
    const parent = alias(tasks, "parent");
    const rows = await a
      .select({ task: tasks.title, board: boards.name, parent: parent.title })
      .from(tasks)
      .innerJoin(boards, eq(boards.id, tasks.boardId))
      .leftJoin(parent, sql`${parent.id} = ${tasks.parentTaskId} or false`)
      .where(isNull(tasks.deletedAt))
      .orderBy(tasks.id);
    expect(rows).toEqual([
      { task: "One a", board: "Board a", parent: null },
      { task: "Two a", board: "Board a", parent: "One a" },
    ]);
  });

  it("stamps new rows and refuses to name or change a workspace", async () => {
    const { a, b } = await setup();
    await a.insert(labels).values({ id: "new", boardId: "board", name: "New" });
    expect(await b.select().from(labels).where(eq(labels.id, "new"))).toEqual([]);
    const foreign = { id: "x", boardId: "board", name: "X", workspaceId: "b" };
    expect(() => a.insert(labels).values(foreign)).toThrow(/workspaceId/);
    expect(() => a.update(labels).set({ ...foreign })).toThrow(/workspaceId/);
    expect(() => a.update(workspaces).set({ ...{ id: "b" } })).toThrow(/id is set by the guard/);
    expect(() =>
      a
        .insert(labels)
        .values({ id: "label", boardId: "board", name: "Y" })
        .onConflictDoUpdate({ target: [labels.workspaceId, labels.id], set: { workspaceId: "b" } }),
    ).toThrow(/workspaceId/);
    // @ts-expect-error a new row cannot name its workspace
    const typed = () => a.insert(labels).values({ id: "x", boardId: "b", name: "X", workspaceId: "b" });
    expect(typed).toThrow();
  });

  it("changes and deletes only its own rows, also without a condition", async () => {
    const { a, titles } = await setup();
    await a.update(tasks).set({ title: "Changed" }).where(sql`false or true`);
    expect(await titles()).toEqual(["Changed", "Changed", "One b", "Two b"]);
    await a.update(tasks).set({ title: "All" });
    expect(await titles()).toEqual(["All", "All", "One b", "Two b"]);
    await a.delete(tasks).where(and(eq(tasks.id, "two"), isNull(tasks.deletedAt)));
    expect(await titles()).toEqual(["All", "One b", "Two b"]);
    await a.delete(tasks);
    expect(await titles()).toEqual(["One b", "Two b"]);
  });

  it("closes the ways around it", async () => {
    const { a, db } = await setup();
    const query = () => a.select().from(tasks) as unknown as Record<string, (...args: unknown[]) => unknown>;
    expect(() => query().crossJoin?.(boards)).toThrow(/not available/);
    expect(() => query().union?.(db.select().from(tasks))).toThrow(/not available/);
    expect(() => query().innerJoin?.(sql`boards`, sql`true`)).toThrow(/Only tables/);
    expect(() => query().where?.(() => sql`true`)).toThrow(/not a function/);
    // @ts-expect-error accounts belong to no workspace
    expect(() => a.select().from(users)).toThrow(/use ctx.server/);
    expect(() => workspaceDb(db, "")).toThrow();
  });

  it("keeps server tables apart", async () => {
    const { db } = await setup();
    const server = serverDb(db);
    expect(await server.select({ id: users.id }).from(users)).toEqual([]);
    // @ts-expect-error tasks belong to a workspace
    expect(() => server.select().from(tasks)).toThrow(/use ctx.ws/);
    expect(() => server.select().from(users).innerJoin(workspaceMembers, sql`true`)).toThrow(/use ctx.ws/);
    // @ts-expect-error a workspace is reached through ctx.ws
    expect(() => server.select().from(workspaces)).toThrow(/use ctx.ws/);
  });

  it("follows the context into transactions and refuses a half changed one", async () => {
    const ctx = await createTestCtx();
    await tx(ctx, async (inner) => {
      expect(accountsDb(inner)).toBe(inner.db);
      expect(accountsDb(inner)).not.toBe(accountsDb(ctx));
      expect(inner.ws.workspaceId).toBe(ctx.workspace.id);
    });
    const other = { ...ctx.workspace, id: "other" };
    await expect(tx({ ...ctx, workspace: other }, async () => {})).rejects.toThrow(/createCtx/);
    expect(createCtx({ ...ctx, workspace: other }).ws.workspaceId).toBe("other");
  });
});
