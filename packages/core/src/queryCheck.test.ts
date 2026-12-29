import { and, sql as q, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { tx } from "./ctx";
import { checkServerQuery, checkWorkspaceQuery } from "./queryCheck";
import { createTestCtx, testDb } from "./testing";

/** $1 is the workspace, $2 is another one and $3 is any other value. */
const check = (text: string) => checkWorkspaceQuery(text, ["mine", "other", "x"], "mine");

describe("the check on finished statements", () => {
  it("accepts statements that name their workspace on every level", () => {
    for (const text of [
      "select id from tasks where workspace_id = $1 and id = $3",
      `select "id" from "tasks" where ("tasks"."workspace_id" = $1 and ("tasks"."id" = $3 or true)) limit $3`,
      `select "p"."id" from "tasks" inner join "tasks" "p" on ("p"."workspace_id" = $1 and ("p"."id" = $3)) where "tasks"."workspace_id" = $1::text`,
      "select t.id from tasks t left join boards b on b.workspace_id = t.workspace_id and b.id = t.board_id where t.workspace_id = $1",
      "with recursive d(id) as (select id from tasks where workspace_id = $1 union select t.id from tasks t join d on t.parent_task_id = d.id where t.workspace_id = $1) select id from d",
      "update tasks as t set position = v.position from (values ($3::text, $3::integer)) as v(id, position) where t.workspace_id = $1 and t.id = v.id",
      "insert into labels (workspace_id, id) values ($1, $3), ($1, $3) on conflict do nothing",
      "insert into labels (workspace_id, id) values ($1, $3) on conflict (workspace_id, id) do update set name = $3",
      "insert into labels (id, workspace_id) select id, $1 from labels where workspace_id = $1",
      "delete from tasks where workspace_id = $1",
      "select m.user_id from workspace_members m join users u on u.id = m.user_id where m.workspace_id = $1",
      "select w.id from workspaces w left join workspace_members m on m.workspace_id = w.id where w.id = $1",
      "select 1 from tasks t where t.workspace_id = $1 and exists (select 1 from task_labels l where l.workspace_id = t.workspace_id)",
      "select id from tasks where workspace_id = $1 and title is distinct from $3 for no key update",
      "select id from tasks where workspace_id = $1 and position between $3 and $3 and case when true and false then true end",
      "select pg_advisory_xact_lock($3::bigint)",
      "select x.value from jsonb_array_elements($3::jsonb) with ordinality as x(value, n) where x.value = 'it''s \\'",
    ]) {
      expect(() => check(text), text).not.toThrow();
    }
  });

  it("refuses a table that nothing holds to the workspace", () => {
    for (const text of [
      "select id from tasks where id = $3",
      "select id from tasks",
      "select 1 from tasks t join boards b on b.id = t.board_id where t.workspace_id = $1",
      "select 1 from tasks t, boards b where t.workspace_id = $1 and b.id = t.board_id",
      "select id from tasks where workspace_id = $1 and board_id in (select id from boards where archived_at is null)",
      "select (select count(*) from tasks) from boards where workspace_id = $1",
      "select id from boards where workspace_id = $1 order by (select count(*) from tasks)",
      "select id from tasks where workspace_id = $1 union select id from tasks",
      "(select id from tasks where workspace_id = $1) union all (select id from tasks)",
      "with x as (select id from tasks) select id from x",
      "with x as (delete from tasks returning id) select id from x",
      "with recursive d(id) as (select id from tasks where workspace_id = $1 union select t.id from tasks t join d on t.parent_task_id = d.id) select id from d",
      "select 1 from tasks t where t.workspace_id = $1 and exists (select 1 from tasks t where t.id = $3)",
      "update tasks set title = null where id = $3",
      "update tasks set title = null from boards where tasks.workspace_id = $1 and boards.id = tasks.board_id",
      "delete from tasks where id = $3",
      "delete from tasks using boards where tasks.workspace_id = $1 and boards.id = tasks.board_id",
      "select 1 from (select id from tasks) x",
    ]) {
      expect(() => check(text), text).toThrow(/nothing holds/);
    }
  });

  it("refuses conditions that look right and hold nothing", () => {
    for (const text of [
      // Another workspace's id, whatever the source called it.
      "select id from tasks where workspace_id = $2",
      "select id from tasks where workspace_id = 'mine'",
      "select id from tasks where workspace_id = workspace_id",
      "select 1 from tasks t join boards b on b.workspace_id = t.workspace_id",
      "select 1 from tasks t where t.workspace_id = t.workspace_id",
      // An `or` beside it, also from a part put in without brackets.
      "select id from tasks where workspace_id = $1 or true",
      "select id from tasks where workspace_id = $1 and id = $3 or true",
      "select id from tasks where (workspace_id = $1 or true)",
      "select id from tasks where not workspace_id = $1",
      "select id from tasks where not (workspace_id = $1)",
      "select id from tasks where (workspace_id = $1) is not null",
      "select id from tasks where workspace_id = $1 = false",
      "select id from tasks where workspace_id <> $1",
      "select id from tasks where case when id = $3 and workspace_id = $1 and true then true else true end",
      // Comments and strings.
      "select id from tasks -- where workspace_id = $1",
      "select id from tasks /* where workspace_id = $1 */",
      "select id from tasks where title = ' and workspace_id = $1'",
      // The condition of a left join does not limit the table before it.
      "select 1 from tasks t left join boards b on t.workspace_id = $1 and b.workspace_id = $1",
      "select 1 from tasks t join workspaces w on w.id = $1",
      "select w.id from workspaces w where w.slug = $3",
    ]) {
      expect(() => check(text), text).toThrow(/not held to its workspace/);
    }
  });

  it("refuses to write into another workspace", () => {
    for (const text of [
      "insert into labels (id) values ($3)",
      "insert into labels values ($1, $3)",
      "insert into labels (workspace_id, id) values ($2, $3)",
      "insert into labels (workspace_id, id) values ($1, $3), ($2, $3)",
      "insert into labels (workspace_id, id) values (default, $3)",
      "insert into labels (workspace_id, id) select $2, id from labels where workspace_id = $1",
      "insert into labels (workspace_id, id) select workspace_id, id from labels where workspace_id = $2",
      "insert into labels (workspace_id, id) select $1, id from labels",
      "insert into api_tokens (workspace_id, id) values ($1, $3) on conflict (token_hash) do update set name = $3",
      "insert into api_tokens (workspace_id, id) values ($1, $3) on conflict on constraint k do update set name = $3",
      "insert into labels (workspace_id, id) values ($1, $3) on conflict (workspace_id, id) do update set workspace_id = $2",
      "update tasks set workspace_id = $2 where workspace_id = $1",
      "update tasks set (workspace_id) = ($2) where workspace_id = $1",
      "update workspaces set name = $3 where id = $1",
      "delete from workspaces where id = $1",
      "insert into workspaces (id) values ($1)",
      "insert into users (id) values ($3)",
      "update users set role = 'owner' where id = $3",
    ]) {
      expect(() => check(text), text).toThrow(/not held to its workspace/);
    }
  });

  it("shows only people whom a membership names", () => {
    for (const text of [
      "select username from users where id = $3",
      "select u.username from workspace_members m join users u on true where m.workspace_id = $1",
      "select u.username from workspace_members m join users u on u.id = m.user_id",
      "select u.username from tasks t join users u on u.id = t.assignee_id where t.workspace_id = $1",
      "select timezone from user_settings where user_id = $3",
      "select id from sessions",
    ]) {
      expect(() => check(text), text).toThrow(/not held to its workspace/);
    }
  });

  it("refuses what it does not know instead of letting it pass", () => {
    for (const text of [
      "select id from only tasks where workspace_id = $1",
      "select id from public.tasks where workspace_id = $1",
      "table tasks",
      "truncate tasks",
      "truncate table tasks",
      "lock table tasks",
      "copy tasks to stdout",
      "drop table tasks",
      "do $$ begin delete from tasks; end $$",
      "select 1; delete from tasks",
      "set search_path to x",
      "explain select 1",
      "merge into tasks using boards on true when matched then delete",
      "select id from task_view",
      "select id from pg_stat_activity",
      "with tasks as (select 1) select * from tasks",
      "select 1 from tasks t right join boards b on b.workspace_id = $1 where t.workspace_id = $1",
      "select 1 from tasks t full join boards b on b.workspace_id = $1 where t.workspace_id = $1",
      "select 1 from tasks natural join boards where tasks.workspace_id = $1",
      "select 1 from tasks join boards using (workspace_id) where tasks.workspace_id = $1",
      "select 1 from tasks t, tasks t where t.workspace_id = $1",
      "select E'\\' from tasks where workspace_id = $1",
      "select (1 from tasks",
      "select extract(day from tasks) from boards where workspace_id = $1",
    ]) {
      expect(() => check(text), text).toThrow(/not held to its workspace/);
    }
  });

  it("refuses a table named in any form it does not read, wherever that is", () => {
    for (const text of [
      "select name from (table boards) b",
      "select id from (table tasks) t",
      "select 1 from ((table tasks)) t",
      "select t.title, b.name from (tasks t join boards b on b.workspace_id = t.workspace_id and b.id = t.board_id) where $3::text is not null",
      "select t.title from (tasks t cross join boards b) where t.workspace_id = $1",
      "select t.id from (tasks t join boards b on b.workspace_id = $1 and b.id = t.board_id)",
      "select l.id from labels l join (tasks t2 join boards b2 on true) on true where l.workspace_id = $1",
      "select l.id from labels l, lateral (table tasks) x where l.workspace_id = $1",
      "select 1 from labels where workspace_id = $1 and exists (table tasks)",
      "select id from labels where workspace_id = $1 and board_id in (table boards)",
      "select id from labels where workspace_id = $1 and name = any (table tasks)",
      "select id from labels where workspace_id = $1 and name = any (array(table tasks))",
      "select case when true then (table tasks) end from labels where workspace_id = $1",
      "select id from labels where workspace_id = $1 order by (table tasks)",
      "update labels set name = 'x' where workspace_id = $1 returning (table tasks)",
      "update labels set name = (table tasks) where workspace_id = $1",
      "insert into labels (workspace_id, id) values ($1, (table tasks))",
      "delete from labels where workspace_id = $1 and exists (table sessions)",
      "select id as x, tasks from labels where workspace_id = $1",
      "with x as (select 1), y as (table tasks) select 1 from y",
      "select id from labels where workspace_id = $1 union table tasks",
    ]) {
      expect(() => check(text), text).toThrow(/not held to its workspace/);
    }
    for (const text of [
      "select t.id as tasks, 'tasks' as labels from tasks t where t.workspace_id = $1 for update of t",
      "select tasks.id from tasks join labels on labels.workspace_id = tasks.workspace_id where tasks.workspace_id = $1 for share of tasks, labels",
      "select count(tasks.*) from tasks where tasks.workspace_id = $1",
    ]) {
      expect(() => check(text), text).not.toThrow();
    }
  });

  it("lets a name stand before a dot only when it is an alias, never a schema", () => {
    for (const text of [
      "select id from labels where workspace_id = $1 and exists (table public.users)",
      "select id from labels where workspace_id = $1 and board_id in (table public.boards)",
      "select l.id from labels l, lateral (table public.tasks) x where l.workspace_id = $1",
      "select * from (table public.boards) b",
      "select id from public.labels where workspace_id = $1",
      "select id from labels where workspace_id = $1 and boards.name = $3",
      "select id from labels where workspace_id = $1 and exists (select 1 from boards.name)",
      "select (tasks.labels).id from tasks where tasks.workspace_id = $1",
      "table labels",
    ]) {
      expect(() => check(text), text).toThrow(/not held to its workspace/);
    }
  });

  it("refuses `select … into`, which makes a table that belongs to no workspace", () => {
    for (const text of [
      "select id into copy from tasks where workspace_id = $1",
      "select id into temp table copy from tasks where workspace_id = $1",
      "select * into unlogged copy from tasks where workspace_id = $1",
      "with x as (select 1) select id into copy from tasks where workspace_id = $1",
      "select id from tasks where workspace_id = $1 union select id into copy from tasks where workspace_id = $1",
      "(select 1 into copy)",
    ]) {
      expect(() => check(text), text).toThrow(/not held to its workspace/);
    }
    expect(() => check(`select id as "into" from tasks where workspace_id = $1`)).not.toThrow();
  });

  it("allows only functions it knows, since others can read tables from a text", () => {
    for (const call of [
      "query_to_xml('select * from tasks', true, false, '')",
      "pg_catalog.query_to_xml('select * from tasks', true, false, '')",
      `"query_to_xml"('select * from tasks', true, false, '')`,
      "table_to_xml('tasks', true, false, '')",
      "database_to_xml(true, false, '')",
      "schema_to_xml('public', true, false, '')",
      "pg_ls_dir('.')",
      "pg_read_file($3)",
      "to_regclass($3)",
      "dblink($3, $3)",
      "my_function()",
    ]) {
      for (const text of [
        `select ${call}`,
        `select ${call} from labels where workspace_id = $1`,
        `select 1 from ${call} x`,
        `select id from labels where workspace_id = $1 and exists (select ${call})`,
      ]) {
        expect(() => check(text), text).toThrow(/not held to its workspace/);
      }
    }
    expect(() =>
      check(
        "select 1 from xmltable('/a' passing query_to_xml('select 1', true, false, '') columns x text) t",
      ),
    ).toThrow(/not in the list of functions/);
  });

  it("accepts a derived table called like a real one, which hides it", () => {
    expect(() =>
      check("select tasks.n from (select count(*) as n from labels where workspace_id = $1) tasks"),
    ).not.toThrow();
    expect(() =>
      check(
        "select 1 from (select $2::text as workspace_id) tasks join labels on labels.workspace_id = tasks.workspace_id",
      ),
    ).toThrow(/nothing holds labels/);
  });

  it("does not take a derived table for the table outside with the same name", () => {
    for (const from of [
      "(select $2::text as workspace_id) t",
      "(select $2::text as workspace_id) as t",
      "jsonb_to_recordset($3) as t(workspace_id text)",
      "x t",
    ]) {
      const text = `with x as (select $2::text as workspace_id) select t.id from tasks t where t.workspace_id = $1 and exists (select 1 from ${from} join labels l on l.workspace_id = t.workspace_id)`;
      expect(() => check(text), text).toThrow(/nothing holds labels/);
    }
  });

  it("says what to write instead", () => {
    expect(() => check("select id from tasks where workspace_id = any($1)")).toThrow(
      "nothing holds tasks to it; compare its workspace_id with `=`, not beside an `or`",
    );
    expect(() => check("select 1 from tasks join labels using (id) where tasks.workspace_id = $1")).toThrow(
      "write its joins as `join … on …`",
    );
  });

  it("keeps statements about accounts away from workspaces", () => {
    expect(() => checkServerQuery('select "id" from "users" where "users"."id" = $1')).not.toThrow();
    for (const text of [
      "select id from tasks",
      "select 1 from users where exists (select 1 from workspace_members)",
      'select "slug" from "workspaces"',
    ]) {
      expect(() => checkServerQuery(text), text).toThrow(/use ctx.ws/);
    }
  });
});

describe("the check in a context", () => {
  it("sees what Postgres would get, however the source writes it", async () => {
    const ctx = await createTestCtx();
    const { ws } = ctx;
    const refused = expect.objectContaining({
      message: expect.stringContaining("not held to its workspace"),
    });
    const unbracketed = sql`true or true`;
    const row = { workspaceId: "other" };
    const { workspaceId } = row;
    for (const build of [
      () => q`select id from tasks`,
      (own: string) => sql`select id from tasks where workspace_id = ${own} and ${unbracketed}`,
      () => sql`select id from tasks where workspace_id = ${row.workspaceId}`,
      () => sql`select id from tasks where workspace_id = ${workspaceId}`,
      () => sql`select id from tasks ${sql.raw("-- where workspace_id = $1")}`,
      () => sql`select id from ${sql.identifier("tasks")}`,
      () => sql.raw("truncate tasks"),
    ]) {
      await expect((async () => await ws.execute(build))()).rejects.toEqual(refused);
    }
    // Raw parts inside a query of the guard are read as well.
    const { boards, tasks } = await import("@taskboard/database/schema");
    const count = sql<number>`(select count(*) from tasks)`;
    await expect((async () => await ws.select({ count }).from(boards))()).rejects.toEqual(refused);
    const elsewhere = sql`exists (select 1 from boards where boards.id = ${tasks.boardId})`;
    await expect((async () => await ws.select().from(tasks).where(and(elsewhere)))()).rejects.toEqual(
      refused,
    );
    expect(ctx).not.toHaveProperty("db");
  });

  it("reaches queries in a transaction and savepoint", async () => {
    const ctx = await createTestCtx();
    await tx(ctx, async (ctx) => {
      await expect((async () => await ctx.ws.execute(() => sql`select id from tasks`))()).rejects.toThrow(
        /held/,
      );
      await tx(ctx, async (ctx) => {
        await expect((async () => await ctx.ws.execute(() => sql`select id from tasks`))()).rejects.toThrow(
          /held/,
        );
      });
      expect((await testDb(ctx).execute(sql`select 1 as one`)).rows).toEqual([{ one: 1 }]);
    });
  });
});
