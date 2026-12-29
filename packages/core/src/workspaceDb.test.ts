import * as schema from "@taskboard/database/schema";
import { workspaceMembers } from "@taskboard/database/schema";
import { ensureTestWorkspace, useTestDb } from "@taskboard/database/testing";
import { and, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { accountsDb, createCtx, tx } from "./ctx";
import { createTestCtx } from "./testing";
import { serverDb, type WorkspaceDb, workspaceDb } from "./workspaceDb";

const { apiTokens, boards, labels, tasks, users, workspaces } = schema;

const person = (id: string) => ({ id, username: id, email: `${id}@example.com`, passwordHash: "x" });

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
    expect(() => a.insert(labels).values(foreign)).toThrow(/another workspace/);
    expect(() => a.update(labels).set({ ...foreign })).toThrow(/cannot be changed/);
    const conflicting = () => a.insert(labels).values({ id: "label", boardId: "board", name: "Y" });
    const own = [labels.workspaceId, labels.id];
    expect(() => conflicting().onConflictDoUpdate({ target: own, set: { workspaceId: "b" } })).toThrow(
      /cannot be changed/,
    );
    await conflicting().onConflictDoUpdate({ target: own, set: { name: "Y" } });
    expect(await b.select({ name: labels.name }).from(labels)).toEqual([{ name: "Label b" }]);
    // A row read here may go back in as it is.
    const [row] = await a.select().from(labels).where(eq(labels.id, "new"));
    if (!row) throw new Error("label missing");
    await a.insert(labels).values({ ...row, id: "copy", name: "Copy" });
    expect(await a.select().from(labels)).toHaveLength(3);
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
      expect(accountsDb(inner)).not.toBe(accountsDb(ctx));
      expect(inner.ws.workspaceId).toBe(ctx.workspace.id);
    });
    const other = { ...ctx.workspace, id: "other" };
    await expect(tx({ ...ctx, workspace: other }, async () => {})).rejects.toThrow(/createCtx/);
    expect(createCtx({ ...ctx, db: accountsDb(ctx), workspace: other }).ws.workspaceId).toBe("other");
  });

  it("refuses a conflict that could hit a row of another workspace", async () => {
    const { a, b, db } = await setup();
    await db.insert(users).values([person("ann"), person("bob")]);
    const key = (userId: string, id: string) => ({ id, userId, name: id, tokenHash: "same", prefix: "p" });
    await b.insert(apiTokens).values(key("bob", "key-b"));
    const taking = a.insert(apiTokens).values(key("ann", "key-a"));
    expect(() => taking.onConflictDoUpdate({ target: apiTokens.tokenHash, set: { name: "Taken" } })).toThrow(
      /conflict target/,
    );
    expect(await b.select({ name: apiTokens.name }).from(apiTokens)).toEqual([{ name: "key-b" }]);
  });

  it("shows the workspace itself, and changes only its settings", async () => {
    const { a, db } = await setup();
    const other = alias(workspaces, "other");
    const joined = a.select({ slug: other.slug }).from(boards).leftJoin(other, sql`true`);
    expect(await joined).toEqual([{ slug: "a" }]);
    await a.updateSettings({ timezone: "Asia/Tokyo" });
    const zones = await db.select({ zone: workspaces.timezone }).from(workspaces).orderBy(workspaces.id);
    expect(zones).toEqual([{ zone: "Asia/Tokyo" }, { zone: null }]);
    // @ts-expect-error only reading
    expect(() => a.delete(workspaces)).toThrow(/updateSettings/);
    // @ts-expect-error only reading
    expect(() => a.update(workspaces).set({ name: "X" })).toThrow(/updateSettings/);
    // @ts-expect-error only reading
    expect(() => a.insert(workspaces).values({ id: "c", slug: "c", name: "C" })).toThrow(/updateSettings/);
    // @ts-expect-error a name is not a setting
    await a.updateSettings({ name: "X", updatedAt: "2026-01-01T00:00:00.000Z" });
    expect(await a.select({ name: workspaces.name }).from(workspaces)).toEqual([{ name: "Workspace" }]);
    await expect(workspaceDb(db, "gone").updateSettings({ timezone: "UTC" })).rejects.toThrow(/gone/);
  });

  it("shows only the people who are in the workspace", async () => {
    const { a, b, db } = await setup();
    await db.insert(users).values([person("ann"), person("bob")]);
    await a.insert(workspaceMembers).values({ userId: "ann" });
    await b.insert(workspaceMembers).values({ userId: "bob" });
    const everybody = a.select({ name: users.username }).from(workspaceMembers).innerJoin(users, sql`true`);
    expect(await everybody).toEqual([{ name: "ann" }]);
    expect(() => a.select().from(tasks).leftJoin(users, sql`true`)).toThrow(/Join users to workspaceMembers/);
    expect(() => a.select().from(workspaceMembers).leftJoin(schema.sessions, sql`true`)).toThrow(
      /no workspace/,
    );
    const renamed = alias(users, "u");
    expect(() => a.select().from(workspaceMembers).leftJoin(renamed, sql`true`)).toThrow(/no workspace/);
  });

  it("refuses a context from outside while a transaction is open", async () => {
    const ctx = await createTestCtx();
    await ctx.ws.insert(boards).values({ id: "board", name: "Board", key: "WEB" });
    const label = { id: "l", boardId: "board", name: "Outside" };
    await tx(ctx, async (inner) => {
      await expect((async () => await ctx.ws.insert(labels).values(label))()).rejects.toThrow(
        /outside the active/,
      );
      await expect((async () => await ctx.server.select().from(users))()).rejects.toThrow(
        /outside the active/,
      );
      await expect(ctx.ws.updateSettings({ timezone: "UTC" })).rejects.toThrow(/outside the active/);
      // A savepoint is on the same connection, so both contexts are fine there.
      await tx(inner, async (nested) => {
        await inner.ws.insert(labels).values(label);
        expect(await nested.ws.select().from(labels)).toHaveLength(1);
      });
    });
    expect(await ctx.ws.select().from(labels)).toHaveLength(1);
  });
});
