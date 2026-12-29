import type { Db } from "@taskboard/database";
import { type userSettings, users, workspaceMembers, workspaces } from "@taskboard/database/schema";
import { and, eq, getTableColumns, is, type SQL, sql } from "drizzle-orm";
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
import { checkServerQuery, checkWorkspaceQuery } from "./queryCheck";

/**
 * The guard between services and the database. `WorkspaceDb` adds the workspace to every query, so a
 * service cannot read or change another workspace's rows by forgetting to name its own. `ServerDb`
 * reaches the few tables that belong to no workspace. Queries keep drizzle's own types and methods.
 *
 * In development and tests every finished statement is also read once more by `queryCheck.ts`, which
 * covers the raw SQL that the guard cannot add anything to.
 */

/** Off in production, where the statements are the ones the tests have seen. */
const CHECKS_QUERIES = process.env.NODE_ENV !== "production";

type WorkspaceTable = PgTable & { workspaceId: PgColumn };
type ServerTable = typeof users | typeof userSettings;

/** Joins and unions the guard has no safe form for, and nothing here needs. */
type Refused =
  | "rightJoin"
  | "fullJoin"
  | "crossJoin"
  | "leftJoinLateral"
  | "innerJoinLateral"
  | "crossJoinLateral"
  | SetOperator;
type SetOperator = "union" | "unionAll" | "intersect" | "intersectAll" | "except" | "exceptAll";

type Selecting<Allowed extends PgTable, Fields extends SelectedFields | undefined> = {
  from<T extends Allowed>(
    table: T,
  ): Omit<
    CreatePgSelectFromBuilderMode<
      "db",
      T["_"]["name"],
      Fields extends undefined ? T["_"]["columns"] : Fields,
      Fields extends undefined ? "single" : "partial"
    >,
    Refused
  >;
};

type Reads<Allowed extends PgTable> = {
  select(): Selecting<Allowed, undefined>;
  select<Fields extends SelectedFields>(fields: Fields): Selecting<Allowed, Fields>;
  selectDistinct<Fields extends SelectedFields>(fields: Fields): Selecting<Allowed, Fields>;
};
type Writes<Allowed extends PgTable> = {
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
/** A row to insert; the guard adds the workspace. */
export type NewRow<T extends PgTable> = Omit<T["$inferInsert"], "workspaceId">;

type Row<T extends PgTable> = Omit<PgInsertValue<T>, "workspaceId">;
/** What a workspace's own settings may change; its name and address get their own rules. */
type WorkspaceSettings = Partial<
  Pick<typeof workspaces.$inferInsert, "timezone" | "defaultStages" | "updatedAt">
>;

export type WorkspaceDb = Reads<WorkspaceTable | typeof workspaces> &
  Writes<WorkspaceTable> & {
    readonly workspaceId: string;
    /** Changes the settings of the workspace itself, the only change to its row there is here. */
    updateSettings(values: WorkspaceSettings): Promise<void>;
    /**
     * Runs raw SQL. `build` receives the workspace id, and every workspace table it names needs
     * `workspace_id = ${workspaceId}` in the same query level; `queryCheck.ts` refuses it otherwise.
     */
    execute<T extends Record<string, unknown> = Record<string, unknown>>(
      build: (workspaceId: string) => SQL,
    ): ReturnType<typeof executeAs<T>>;
  };
export type ServerDb = Reads<ServerTable> & Writes<ServerTable>;

function executeAs<T extends Record<string, unknown>>(db: Db, query: SQL) {
  return db.execute<T>(query);
}

type Scope = {
  /** What every row of `table` must fulfil; throws for a table that may not be used here. */
  conditionFor(table: PgTable): SQL | undefined;
  /** The condition under which a query on `base` may join `table`, beside the given one. */
  joining(table: PgTable, base: PgTable): SQL | undefined;
  /** The workspace that new rows get and no change may touch. */
  workspaceId: string | undefined;
};

/** Both conditions; the given one in brackets, so an `or` in it cannot reach past the scope. */
function both(scope: SQL | undefined, given: unknown): SQL | undefined {
  if (given === undefined) return scope;
  if (typeof given === "function") throw new Error("Pass a condition, not a function");
  return scope ? and(scope, sql`(${given as SQL})`) : (given as SQL);
}

type Method = (...args: unknown[]) => unknown;
type Query = Record<string, Method>;
const REFUSED = [
  ...["rightJoin", "fullJoin", "crossJoin", "leftJoinLateral", "innerJoinLateral", "crossJoinLateral"],
  ...["union", "unionAll", "intersect", "intersectAll", "except", "exceptAll", "from"],
];

/** Puts the scope on a query and keeps it there: a later `where` or join adds to it. */
function scoped(query: unknown, table: PgTable, scope: Scope): unknown {
  const target = query as Query;
  const condition = scope.conditionFor(table);
  const where = (target.where as Method).bind(target);
  target.where = (given) => where(both(condition, given));
  if (condition) where(condition);
  for (const name of ["leftJoin", "innerJoin"]) {
    const join = target[name]?.bind(target);
    if (!join) continue;
    target[name] = (joined, on) => {
      if (!is(joined, PgTable)) throw new Error("Only tables can be joined");
      if (on === undefined) throw new Error("A join needs a condition");
      return join(joined, both(scope.joining(joined, table), on));
    };
  }
  for (const name of REFUSED) {
    if (name in target) {
      target[name] = () => {
        throw new Error(`${name} is not available here`);
      };
    }
  }
  return query;
}

function queries(db: Db, scope: Scope): Reads<PgTable> & Writes<PgTable> {
  const { workspaceId } = scope;
  const refuseWorkspace = (values: object) => {
    if (workspaceId !== undefined && "workspaceId" in values) {
      throw new Error("The workspace of a row cannot be changed");
    }
  };
  /** A row read from this workspace may go back in as it is; one of another may not. */
  const stamped = (row: { workspaceId?: unknown }) => {
    if (workspaceId === undefined) return row;
    if (row.workspaceId !== undefined && row.workspaceId !== workspaceId) {
      throw new Error("That row belongs to another workspace");
    }
    return { ...row, workspaceId };
  };
  const selecting = (start: { from(table: PgTable): unknown }) => ({
    from: (table: PgTable) => scoped(start.from(table), table, scope),
  });
  const writable = (table: PgTable) => {
    scope.conditionFor(table);
    if (realNameOf(table) === "workspaces") throw new Error("Use updateSettings to change the workspace");
  };
  const built = {
    select: (fields?: SelectedFields) => selecting((fields ? db.select(fields) : db.select()) as never),
    selectDistinct: (fields: SelectedFields) => selecting(db.selectDistinct(fields) as never),
    insert(table: PgTable) {
      writable(table);
      return {
        values(rows: object | object[]) {
          const query = db.insert(table).values([rows].flat().map(stamped) as never);
          const target = query as unknown as Query;
          const update = (target.onConflictDoUpdate as Method).bind(target);
          target.onConflictDoUpdate = (config) => {
            const { set, target: keys } = config as { set: object; target: unknown };
            refuseWorkspace(set);
            if (workspaceId !== undefined && ![keys].flat().includes(workspaceColumn(table))) {
              // Without it the row in the way may be another workspace's.
              throw new Error("Name workspaceId in the conflict target");
            }
            return update(config);
          };
          return query;
        },
      };
    },
    update(table: PgTable) {
      writable(table);
      return {
        set(values: object) {
          refuseWorkspace(values);
          return scoped(db.update(table).set(values), table, scope);
        },
      };
    },
    delete(table: PgTable) {
      writable(table);
      return scoped(db.delete(table), table, scope);
    },
  };
  return built as unknown as Reads<PgTable> & Writes<PgTable>;
}

/** The table's name in the database, also when a query calls it something else. */
const realNameOf = (table: PgTable): string =>
  (table as unknown as Record<symbol, string>)[Symbol.for("drizzle:OriginalName")] as string;

/** The same database, but `before` sees every statement on its way out and may refuse it. */
function watched(db: Db, before: (text: string, params: unknown[]) => void): Db {
  type Session = { prepareQuery(query: { sql: string; params: unknown[] }, ...rest: unknown[]): unknown };
  const { session } = db as unknown as { session: Session };
  const watchedSession: Session = Object.assign(Object.create(session) as Session, {
    prepareQuery(...args: Parameters<Session["prepareQuery"]>) {
      before(args[0].sql, args[0].params);
      return session.prepareQuery(...args);
    },
  });
  return Object.assign(Object.create(db) as Db, { session: watchedSession });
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

/** Called before every query; throws when the query may not run now, see `createCtx`. */
type MayRun = () => void;

/** The database as one workspace sees it. */
export function workspaceDb(db: Db, workspaceId: string, mayRun: MayRun = () => {}): WorkspaceDb {
  if (!workspaceId) throw new Error("A workspace id is needed");
  const conditionFor = (table: PgTable): SQL => {
    const name = realNameOf(table);
    const columns = getTableColumns(table);
    const column = name === "workspaces" ? columns.id : workspaceColumn(table);
    if (!column) throw new Error(`${name} belongs to no workspace; use ctx.server`);
    return eq(column, workspaceId);
  };
  const own = watched(db, (text, params) => {
    mayRun();
    if (CHECKS_QUERIES) checkWorkspaceQuery(text, params, workspaceId);
  });
  const guard: WorkspaceDb = {
    ...(queries(own, {
      workspaceId,
      conditionFor,
      joining(table, base) {
        if (table !== users) return conditionFor(table);
        // Only the people a membership names, so nobody outside the workspace shows up.
        if (base !== workspaceMembers) throw new Error("Join users to workspaceMembers");
        return eq(users.id, workspaceMembers.userId);
      },
    }) as unknown as Reads<WorkspaceTable | typeof workspaces> & Writes<WorkspaceTable>),
    workspaceId,
    async updateSettings({ timezone, defaultStages, updatedAt }) {
      mayRun();
      const values = { timezone, defaultStages, updatedAt };
      const changed = await db.update(workspaces).set(values).where(eq(workspaces.id, workspaceId));
      if (!changed.rowCount) throw new Error("The workspace is gone");
    },
    execute: (build) => executeAs(own, build(workspaceId)),
  };
  plainDbs.set(guard, db);
  return guard;
}

/** The tables that belong to the server and its accounts. What it reads is not limited to a workspace. */
export function serverDb(db: Db, mayRun: MayRun = () => {}): ServerDb {
  const conditionFor = (table: PgTable) => {
    if (realNameOf(table) === "workspaces" || workspaceColumn(table)) {
      throw new Error(`${realNameOf(table)} belongs to a workspace; use ctx.ws`);
    }
    return undefined;
  };
  const own = watched(db, (text) => {
    mayRun();
    if (CHECKS_QUERIES) checkServerQuery(text);
  });
  const scope = { workspaceId: undefined, conditionFor, joining: conditionFor };
  return queries(own, scope) as unknown as ServerDb;
}
