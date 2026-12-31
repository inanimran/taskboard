import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api";
import { eq, getTableName, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { type Db, dbErrorCode, dbErrorConstraint } from "./db";
import * as schema from "./schema";
import { useTestDb } from "./testing";

const tables = Object.values(schema as Record<string, unknown>)
  .filter((value): value is PgTable => is(value, PgTable))
  .map((table) => getTableConfig(table));
const hasWorkspace = (table: (typeof tables)[number]) =>
  table.columns.some((column) => column.name === "workspace_id");
const scoped = tables.filter(hasWorkspace);
const scopedNames = new Set(scoped.map((table) => table.name));

/** Tables about the server and its accounts, which every workspace shares. */
const SERVER_TABLES = [
  "password_reset_links",
  "server_idempotency_keys",
  "sessions",
  "user_settings",
  "users",
  "workspaces",
];

/** Ids kept on purpose without a reference, because the row outlives what it names. */
const LOOSE_IDS = new Set([
  "idempotency_keys.row_id",
  "retired_board_keys.board_id",
  "task_activity.board_id",
  "task_activity.task_id",
  "task_old_identifiers.board_id",
  "tasks.next_task_id",
]);

type Reference = { table: string; column: string; target: string; name: string };

/** Every reference from one workspace table to another, as [column that names the row, its table]. */
const references: Reference[] = scoped.flatMap((table) =>
  table.foreignKeys.flatMap((key) => {
    const { columns, foreignTable } = key.reference();
    const target = getTableName(foreignTable);
    if (!scopedNames.has(target)) return [];
    const [column] = columns.filter((item) => item.name !== "workspace_id");
    if (!column) throw new Error(`${key.getName()} names nothing but the workspace`);
    return [{ table: table.name, column: column.name, target, name: key.getName() }];
  }),
);

async function caught(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("expected the query to fail");
}

const insert = (db: Db, table: string, row: Record<string, unknown>) =>
  db.execute(
    sql`insert into ${sql.identifier(table)} (${sql.join(
      Object.keys(row).map((key) => sql.identifier(key)),
      sql`, `,
    )}) values (${sql.join(
      Object.values(row).map((value) => sql`${value}`),
      sql`, `,
    )})`,
  );

type Rows = Record<string, Record<string, unknown>>;

/** One valid row for every workspace table; ids end in `suffix`. */
function rowsOf(workspace_id: string, user_id: string, suffix: string): Rows {
  const ws = { workspace_id };
  return {
    workspace_members: { ...ws, user_id, role: "owner" },
    workspace_addresses: { ...ws, slug: `old-${workspace_id}` },
    workspace_former_members: { ...ws, user_id, username: "then" },
    api_tokens: {
      ...ws,
      id: `k${suffix}`,
      user_id,
      name: "agent",
      token_hash: `hash-${workspace_id}`,
      prefix: "p",
    },
    workspace_invites: {
      ...ws,
      id: `i${suffix}`,
      token_hash: `invite-${workspace_id}`,
      role: "member",
      created_by_user_id: user_id,
      expires_at: "2026-01-08T00:00:00.000Z",
    },
    boards: { ...ws, id: `b${suffix}`, name: "Web", key: "WEB" },
    retired_board_keys: { ...ws, key: "OLD", board_id: `b${suffix}` },
    user_board_stars: { ...ws, user_id, board_id: `b${suffix}` },
    board_stages: { ...ws, id: `s${suffix}`, board_id: `b${suffix}`, name: "Todo" },
    labels: { ...ws, id: `l${suffix}`, board_id: `b${suffix}`, name: "Bug" },
    board_properties: { ...ws, id: `p${suffix}`, board_id: `b${suffix}`, name: "Size", type: "text" },
    tasks: {
      ...ws,
      id: `t${suffix}`,
      number: 1,
      board_id: `b${suffix}`,
      stage_id: `s${suffix}`,
      title: "One",
    },
    task_labels: { ...ws, task_id: `t${suffix}`, label_id: `l${suffix}` },
    task_dependencies: { ...ws, task_id: `t${suffix}`, depends_on_id: `t2${suffix}` },
    task_property_values: { ...ws, task_id: `t${suffix}`, property_id: `p${suffix}`, value: '"L"' },
    task_old_identifiers: { ...ws, board_id: `b${suffix}`, number: 9, task_id: `t${suffix}` },
    task_comments: { ...ws, id: `c${suffix}`, task_id: `t${suffix}`, body: "Hi" },
    task_mentions: {
      ...ws,
      id: `m${suffix}`,
      source_task_id: `t${suffix}`,
      source_comment_id: `c${suffix}`,
      target_task_id: `t2${suffix}`,
      text: "WEB-2",
    },
    files: { ...ws, id: `f${suffix}`, storage: "local", name: "a.txt", size: 1 },
    file_refs: {
      ...ws,
      id: `r${suffix}`,
      file_id: `f${suffix}`,
      task_id: `t${suffix}`,
      comment_id: `c${suffix}`,
      place: "comment",
    },
    task_activity: {
      ...ws,
      id: `a${suffix}`,
      action: "task.created",
      task_id: `t${suffix}`,
      board_id: `b${suffix}`,
    },
    task_batches: { ...ws, id: `u${suffix}`, ops: "[]" },
    idempotency_keys: { ...ws, actor: "x", key: "k", kind: "task", row_id: `t${suffix}`, request_hash: "h" },
  };
}

async function addWorkspace(db: Db, id: string, suffix = ""): Promise<Rows> {
  await db.insert(schema.users).values({ id, username: id, email: `${id}@example.com`, passwordHash: "x" });
  await db.insert(schema.workspaces).values({ id, slug: id, name: id });
  const rows = rowsOf(id, id, suffix);
  for (const [table, row] of Object.entries(rows)) {
    await insert(db, table, row);
    if (table === "tasks") await insert(db, "tasks", { ...row, id: `t2${suffix}`, number: 2, title: "Two" });
  }
  return rows;
}

describe("workspace tables", () => {
  it("has migrations that match the schema files", async () => {
    const folder = resolve(dirname(fileURLToPath(import.meta.url)), "..", "drizzle", "meta");
    const journal = JSON.parse(readFileSync(resolve(folder, "_journal.json"), "utf8")) as {
      entries: { idx: number }[];
    };
    const last = String(journal.entries.at(-1)?.idx).padStart(4, "0");
    const snapshot = JSON.parse(readFileSync(resolve(folder, `${last}_snapshot.json`), "utf8"));
    expect(await generateMigration(snapshot, generateDrizzleJson(schema, snapshot.id))).toEqual([]);

    // The snapshot is only what drizzle believes; the real database must have the same keys.
    const { db } = await useTestDb();
    const actual = await db.execute<{ name: string }>(sql`
      select conrelid::regclass || '.' || conname as name from pg_constraint
      where contype in ('p', 'f') and connamespace = 'public'::regnamespace
    `);
    const actualNames = new Set(actual.rows.map((row) => row.name));
    const missing = tables.flatMap((table) =>
      [...table.foreignKeys, ...table.primaryKeys]
        .map((key) => `${table.name}.${key.getName()}`)
        .filter((name) => !actualNames.has(name)),
    );
    expect(missing).toEqual([]);
    const defaults = await db.execute(sql`
      select table_name from information_schema.columns
      where table_schema = 'public' and column_name = 'workspace_id' and column_default is not null
    `);
    expect(defaults.rows).toEqual([]);
  });

  it("puts the workspace first in every key and reference", () => {
    expect(
      tables
        .filter((table) => !hasWorkspace(table))
        .map((table) => table.name)
        .sort(),
    ).toEqual(SERVER_TABLES);
    for (const table of scoped) {
      const column = table.columns.find((item) => item.name === "workspace_id");
      expect(column?.notNull, table.name).toBe(true);
      // A row says where it belongs; nothing decides it for a query that forgot.
      expect(column?.hasDefault, table.name).toBe(false);
      expect(table.primaryKeys[0]?.columns[0]?.name, table.name).toBe("workspace_id");
      const referenced = new Set<string>();
      for (const key of table.foreignKeys) {
        const { columns, foreignColumns, foreignTable } = key.reference();
        for (const item of columns) referenced.add(item.name);
        if (!scopedNames.has(getTableName(foreignTable))) continue;
        expect([columns[0]?.name, foreignColumns[0]?.name], key.getName()).toEqual([
          "workspace_id",
          "workspace_id",
        ]);
      }
      // A row that names another one needs a reference, or must be listed above as loose on purpose.
      const loose = table.columns
        .map((item) => item.name)
        .filter((name) => name.endsWith("_id") && name !== "delete_batch_id" && name !== "batch_id")
        .filter((name) => !referenced.has(name) && !LOOSE_IDS.has(`${table.name}.${name}`));
      expect(loose, table.name).toEqual([]);
    }
  });

  it("starts every index of a workspace table with the workspace", async () => {
    const { db } = await useTestDb();
    const indexes = await db.execute<{ tablename: string; indexname: string; indexdef: string }>(
      sql`select tablename, indexname, indexdef from pg_indexes where schemaname = 'public'`,
    );
    const others = indexes.rows
      .filter((row) => scopedNames.has(row.tablename) && !/ USING \w+ \(workspace_id\b/.test(row.indexdef))
      .map((row) => row.indexname)
      .sort();
    // Lookups that start from a secret, a person or an age rather than from a workspace.
    expect(others).toEqual([
      "api_tokens_token_hash_unique",
      "idempotency_keys_created_at_idx",
      "workspace_addresses_slug_unique",
      "workspace_invites_token_hash_unique",
      "workspace_members_user_idx",
    ]);
  });

  it("rejects a row that points to a row of another workspace, in every table", async () => {
    const { db } = await useTestDb();
    const one = await addWorkspace(db, "one", "-one");
    expect(Object.keys(one).sort()).toEqual([...scopedNames].sort());
    await addWorkspace(db, "two", "-two");

    // A reference that ignored the workspace would find the row in "one" and accept this.
    for (const { table, column, target, name } of references) {
      const foreign = target === "workspace_members" ? "one" : one[target]?.id;
      const err = await caught(
        db.execute(
          sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${foreign} where workspace_id = 'two'`,
        ),
      );
      expect(dbErrorCode(err), name).toBe("23503");
      expect(dbErrorConstraint(err), name).toBe(name);
    }
  });

  it("rejects a row of a workspace that does not exist, in every table", async () => {
    const { db } = await useTestDb();
    const one = await addWorkspace(db, "one");
    for (const [table, row] of Object.entries(one)) {
      const unique = ["api_tokens", "workspace_invites"].includes(table)
        ? { token_hash: randomUUID() }
        : table === "workspace_addresses"
          ? { slug: "free" }
          : {};
      const err = await caught(insert(db, table, { ...row, ...unique, workspace_id: "missing" }));
      expect(dbErrorCode(err), table).toBe("23503");
    }
  });

  it("lets two workspaces use the same ids, board keys, task numbers and names", async () => {
    const { db } = await useTestDb();
    await addWorkspace(db, "one");
    await addWorkspace(db, "two");
    expect(await db.select().from(schema.boards)).toHaveLength(2);
    expect(await db.select().from(schema.tasks)).toHaveLength(4);

    const key = await caught(
      insert(db, "boards", { workspace_id: "one", id: "b2", name: "Web", key: "web" }),
    );
    expect(dbErrorConstraint(key)).toBe("boards_key_unique");
    const number = await caught(
      insert(db, "tasks", { workspace_id: "one", id: "t3", number: 1, board_id: "b" }),
    );
    expect(dbErrorConstraint(number)).toBe("tasks_board_number_unique");
  });

  it("keeps agent keys apart on the whole server, because a key says which workspace it is for", async () => {
    const { db } = await useTestDb();
    const one = await addWorkspace(db, "one");
    const two = await addWorkspace(db, "two");
    const copy = { ...two.api_tokens, id: "other", name: "other", token_hash: one.api_tokens?.token_hash };
    const err = await caught(insert(db, "api_tokens", copy));
    expect(dbErrorConstraint(err)).toBe("api_tokens_token_hash_unique");
  });

  it("clears only the stage when a stage goes, and only the default board when a board goes", async () => {
    const { db } = await useTestDb();
    for (const id of ["one", "two"]) {
      await addWorkspace(db, id);
      await insert(db, "boards", { workspace_id: id, id: "b2", name: "Second", key: "SEC" });
      await db
        .update(schema.workspaceMembers)
        .set({ defaultBoardId: "b2", agentSeenSeq: 7 })
        .where(eq(schema.workspaceMembers.workspaceId, id));
    }
    await db.execute(sql`delete from board_stages where workspace_id = 'one' and id = 's'`);
    await db.execute(sql`delete from boards where workspace_id = 'one' and id = 'b2'`);

    const tasks = await db.execute(
      sql`select workspace_id, id, board_id, stage_id, title from tasks where id = 't' order by workspace_id`,
    );
    expect(tasks.rows).toEqual([
      { workspace_id: "one", id: "t", board_id: "b", stage_id: null, title: "One" },
      { workspace_id: "two", id: "t", board_id: "b", stage_id: "s", title: "One" },
    ]);
    const members = await db.execute(
      sql`select workspace_id, user_id, role, default_board_id, agent_seen_seq from workspace_members order by workspace_id`,
    );
    expect(members.rows).toEqual([
      { workspace_id: "one", user_id: "one", role: "owner", default_board_id: null, agent_seen_seq: 7 },
      { workspace_id: "two", user_id: "two", role: "owner", default_board_id: "b2", agent_seen_seq: 7 },
    ]);
  });

  it("removes a workspace's rows with it and leaves the other workspace alone", async () => {
    const { db } = await useTestDb();
    await addWorkspace(db, "one");
    await addWorkspace(db, "two");
    await db.execute(sql`delete from workspaces where id = 'one'`);
    for (const name of scopedNames) {
      const left = await db.execute<{ ws: string }>(
        sql`select distinct workspace_id as ws from ${sql.identifier(name)}`,
      );
      expect(left.rows, name).toEqual([{ ws: "two" }]);
    }
    expect(await db.select().from(schema.users)).toHaveLength(2);
  });

  it("allows one owner per workspace, and one person in several", async () => {
    const { db } = await useTestDb();
    await addWorkspace(db, "one");
    await addWorkspace(db, "two");
    await insert(db, "workspace_members", { workspace_id: "two", user_id: "one", role: "admin" });
    const second = await caught(
      db.execute(
        sql`update workspace_members set role = 'owner' where workspace_id = 'two' and user_id = 'one'`,
      ),
    );
    expect(dbErrorConstraint(second)).toBe("workspace_members_owner_unique");
    const role = await caught(db.execute(sql`update workspace_members set role = 'boss'`));
    expect(dbErrorConstraint(role)).toBe("workspace_members_role_check");
  });

  it("accepts only short lowercase slugs, each once", async () => {
    const { db } = await useTestDb();
    const add = (id: string, slug: string) => db.insert(schema.workspaces).values({ id, slug, name: "Name" });
    await add("1", "acme-2");
    expect(dbErrorConstraint(await caught(add("2", "acme-2")))).toBe("workspaces_slug_unique");
    for (const slug of ["", "Acme", "-acme", "acme-", "a b", "a".repeat(51)]) {
      expect(dbErrorConstraint(await caught(add("3", slug))), slug).toBe("workspaces_slug_check");
    }
    await add("4", "a".repeat(50));
  });
});
