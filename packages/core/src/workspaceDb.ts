import type { Db } from "@taskboard/database";
import { type userSettings, type users, workspaces } from "@taskboard/database/schema";
import { and, eq, getTableColumns, getTableName, is, type SQL, sql } from "drizzle-orm";
import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import {
  type CreatePgSelectFromBuilderMode,
  type PgColumn,
  type PgDeleteBase,
  type PgInsertBase,
  type PgInsertValue,
  PgTable,
  type PgUpdateBuilder,
  type PgUpdateSetSource,
  type SelectedFields,
} from "drizzle-orm/pg-core";

/**
 * The guard between services and the database. `WorkspaceDb` adds the workspace to every query, so a
 * service cannot read or change another workspace's rows by forgetting to name its own. `ServerDb`
 * reaches the few tables that belong to no workspace. Queries keep drizzle's own types and methods.
 */

type WorkspaceTable = PgTable & { workspaceId: PgColumn };
type ServerTable = typeof users | typeof userSettings;

type Selecting<Allowed extends PgTable, Fields extends SelectedFields | undefined> = {
  from<T extends Allowed>(
    table: T,
  ): CreatePgSelectFromBuilderMode<
    "db",
    T["_"]["name"],
    Fields extends undefined ? T["_"]["columns"] : Fields,
    Fields extends undefined ? "single" : "partial"
  >;
};

type Queries<Allowed extends PgTable> = {
  select(): Selecting<Allowed, undefined>;
  select<Fields extends SelectedFields>(fields: Fields): Selecting<Allowed, Fields>;
  selectDistinct<Fields extends SelectedFields>(fields: Fields): Selecting<Allowed, Fields>;
  insert<T extends Allowed>(
    table: T,
  ): { values(rows: Row<T> | Row<T>[]): PgInsertBase<T, NodePgQueryResultHKT> };
  update<T extends Allowed>(
    table: T,
  ): {
    set(
      values: Omit<PgUpdateSetSource<T>, "workspaceId">,
    ): ReturnType<PgUpdateBuilder<T, NodePgQueryResultHKT>["set"]>;
  };
  delete<T extends Allowed>(table: T): PgDeleteBase<T, NodePgQueryResultHKT>;
};
type Row<T extends PgTable> = Omit<PgInsertValue<T>, "workspaceId">;

export type WorkspaceDb = Queries<WorkspaceTable | typeof workspaces> & {
  readonly workspaceId: string;
  /**
   * Runs raw SQL. `build` receives the workspace id, and every workspace table it names needs
   * `workspace_id = ${workspaceId}` in the same query level; `workspaceScope.invariant.test.ts` checks it.
   */
  execute<T extends Record<string, unknown> = Record<string, unknown>>(
    build: (workspaceId: string) => SQL,
  ): ReturnType<typeof executeAs<T>>;
};
export type ServerDb = Queries<ServerTable>;

function executeAs<T extends Record<string, unknown>>(db: Db, query: SQL) {
  return db.execute<T>(query);
}

type Scope = {
  /** What every row of `table` must fulfil; throws for a table that may not be used here. */
  conditionFor(table: PgTable): SQL | undefined;
  /** Columns every new row gets, and no change may touch. */
  fixed(table: PgTable): { id?: string; workspaceId?: string };
  /** Whether a query on allowed tables may also join `table`. */
  mayJoin(table: PgTable): boolean;
};

/** Both conditions; the given one in brackets, so an `or` in it cannot reach past the scope. */
function both(scope: SQL | undefined, given: unknown): SQL | undefined {
  if (given === undefined) return scope;
  if (typeof given === "function") throw new Error("Pass a condition, not a function");
  return scope ? and(scope, sql`(${given as SQL})`) : (given as SQL);
}

type Method = (...args: unknown[]) => unknown;
type Query = Record<string, Method>;
const JOINS = ["leftJoin", "innerJoin", "rightJoin", "fullJoin"];
const UNSCOPED = ["crossJoin", "leftJoinLateral", "innerJoinLateral", "crossJoinLateral", "from"];
const UNIONS = ["union", "unionAll", "intersect", "intersectAll", "except", "exceptAll"];

/** Puts the scope on a query and keeps it there: a later `where` or join adds to it. */
function scoped(query: unknown, table: PgTable, scope: Scope): unknown {
  const target = query as Query;
  const condition = scope.conditionFor(table);
  const where = (target.where as Method).bind(target);
  target.where = (given) => where(both(condition, given));
  if (condition) where(condition);
  for (const name of JOINS) {
    const join = target[name]?.bind(target);
    if (!join) continue;
    target[name] = (joined, on) => {
      if (!is(joined, PgTable)) throw new Error("Only tables can be joined");
      if (on === undefined) throw new Error("A join needs a condition");
      if (scope.mayJoin(joined)) return join(joined, on);
      return join(joined, both(scope.conditionFor(joined), on));
    };
  }
  for (const name of [...UNSCOPED, ...UNIONS]) {
    if (name in target) {
      target[name] = () => {
        throw new Error(`${name} is not available here`);
      };
    }
  }
  return query;
}

function refuseFixed(values: object, fixed: object): void {
  for (const name of Object.keys(fixed)) {
    if (name in values) throw new Error(`${name} is set by the guard and cannot be changed`);
  }
}

function queries(db: Db, scope: Scope): Queries<PgTable> {
  const selecting = (start: { from(table: PgTable): unknown }) => ({
    from: (table: PgTable) => scoped(start.from(table), table, scope),
  });
  const built = {
    select: (fields?: SelectedFields) => selecting((fields ? db.select(fields) : db.select()) as never),
    selectDistinct: (fields: SelectedFields) => selecting(db.selectDistinct(fields) as never),
    insert(table: PgTable) {
      scope.conditionFor(table);
      const fixed = scope.fixed(table);
      return {
        values(rows: object | object[]) {
          const list = [rows].flat();
          for (const row of list) refuseFixed(row, fixed);
          const query = db.insert(table).values(list.map((row) => ({ ...row, ...fixed })) as never);
          const target = query as unknown as Query;
          const update = (target.onConflictDoUpdate as Method).bind(target);
          target.onConflictDoUpdate = (config) => {
            refuseFixed((config as { set: object }).set, fixed);
            return update(config);
          };
          return query;
        },
      };
    },
    update(table: PgTable) {
      scope.conditionFor(table);
      return {
        set(values: object) {
          refuseFixed(values, scope.fixed(table));
          return scoped(db.update(table).set(values), table, scope);
        },
      };
    },
    delete: (table: PgTable) => scoped(db.delete(table), table, scope),
  };
  return built as unknown as Queries<PgTable>;
}

const workspaceColumn = (table: PgTable): PgColumn | undefined =>
  getTableColumns(table).workspaceId as PgColumn | undefined;

/** The plain connection behind a guard, for `ctx.ts` only. */
const plainDbs = new WeakMap<object, Db>();

export function plainDbOf(guard: WorkspaceDb): Db {
  const db = plainDbs.get(guard);
  if (!db) throw new Error("This is not a workspace database");
  return db;
}

/** The database as one workspace sees it. */
export function workspaceDb(db: Db, workspaceId: string): WorkspaceDb {
  if (!workspaceId) throw new Error("A workspace id is needed");
  const guard: WorkspaceDb = {
    ...(queries(db, {
      conditionFor(table) {
        const column = table === workspaces ? workspaces.id : workspaceColumn(table);
        if (!column) throw new Error(`${getTableName(table)} belongs to no workspace; use ctx.server`);
        return eq(column, workspaceId);
      },
      fixed: (table) => (table === workspaces ? { id: workspaceId } : { workspaceId }),
      // Joining an account to a row of this workspace shows only the people that row names.
      mayJoin: (table) => table !== workspaces && !workspaceColumn(table),
    }) as unknown as Queries<WorkspaceTable | typeof workspaces>),
    workspaceId,
    execute: (build) => executeAs(db, build(workspaceId)),
  };
  plainDbs.set(guard, db);
  return guard;
}

/** The tables that belong to the server and its accounts. What it reads is not limited to a workspace. */
export function serverDb(db: Db): ServerDb {
  return queries(db, {
    conditionFor(table) {
      if (table === workspaces || workspaceColumn(table)) {
        throw new Error(`${getTableName(table)} belongs to a workspace; use ctx.ws`);
      }
      return undefined;
    },
    fixed: () => ({}),
    mayJoin: () => false,
  }) as unknown as ServerDb;
}
