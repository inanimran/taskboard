import * as schema from "@taskboard/database/schema";
import { getTableColumns, inArray, sql } from "drizzle-orm";
import type { Ctx } from "../ctx";
import { type ActivityInput, logActivities } from "./activity";
import { reopenQuestionsAnsweredByCompletion } from "./completion";
import type { TaskRow } from "./shared";
import { chunks, insertMany } from "./util";

const A = schema.tasks;
const D = schema.taskDependencies;
const COLUMNS = getTableColumns(A);
/** The types of a task's columns, as SQL. */
const COLUMN_TYPES = new Map([
  ["text", sql`text`],
  ["integer", sql`integer`],
  ["date", sql`date`],
  ["timestamptz(3)", sql`timestamptz`],
]);

export type TaskChange = Partial<Omit<TaskRow, "id" | "workspaceId">>;
export type DependencyEdge = { taskId: string; dependsOnId: string };

/** Writes different new values to many tasks, one statement for all that change the same fields. */
export async function updateTaskRows(ctx: Ctx, changes: ReadonlyMap<string, TaskChange>): Promise<void> {
  const byFields = new Map<string, Array<Record<string, unknown>>>();
  for (const [id, change] of changes) {
    const fields = Object.keys(change).sort();
    if (!fields.length) continue;
    const key = fields.join(" ");
    const list = byFields.get(key);
    if (list) list.push({ ...change, id });
    else byFields.set(key, [{ ...change, id }]);
  }
  for (const [key, rows] of byFields) {
    const columns = key.split(" ").map((field) => ({
      field,
      column: COLUMNS[field as keyof typeof COLUMNS],
    }));
    for (const chunk of chunks(rows)) {
      const values = chunk.map((row) =>
        Object.fromEntries([
          ["id", row.id],
          ...columns.map(({ field, column }) => [
            column.name,
            row[field] === null ? null : column.mapToDriverValue(row[field] as never),
          ]),
        ]),
      );
      const names = columns.map(({ column }) => sql.identifier(column.name));
      const types = columns.map(({ column }) => {
        const type = COLUMN_TYPES.get(column.getSQLType());
        if (!type) throw new Error(`Say in COLUMN_TYPES how to write a ${column.getSQLType()}`);
        return sql`${sql.identifier(column.name)} ${type}`;
      });
      await ctx.ws.execute(
        (workspaceId) => sql`
        update tasks as t
        set ${sql.join(
          names.map((name) => sql`${name} = v.${name}`),
          sql`, `,
        )}
        from jsonb_to_recordset(${schema.jsonText(values)}::jsonb) as v(id text, ${sql.join(types, sql`, `)})
        where t.workspace_id = ${workspaceId} and t.id = v.id
      `,
      );
    }
  }
}

/**
 * Changes to many locked tasks, kept in memory and written together. What reads or changes the
 * same tasks in the database by itself needs `write` first; then the history has its order, too.
 */
export class TaskEdits {
  private readonly rows = new Map<string, TaskRow | null>();
  private changes = new Map<string, TaskChange>();
  private labels = new Map<string, string[]>();
  private properties = new Map<string, Record<string, unknown>>();
  private removedEdges: DependencyEdge[] = [];
  private addedEdges: DependencyEdge[] = [];
  private reopened: Array<{ id: string; completedAt: string | null }> = [];
  private activity: ActivityInput[] = [];

  constructor(
    private readonly ctx: Ctx,
    /** When all of this happens, for `updatedAt`. */
    private readonly nowIso: string,
  ) {}

  async load(ids: Iterable<string>): Promise<void> {
    const missing = [...new Set(ids)].filter((id) => !this.rows.has(id));
    for (const id of missing) this.rows.set(id, null);
    for (const chunk of chunks(missing)) {
      for (const row of await this.ctx.ws.select().from(A).where(inArray(A.id, chunk))) {
        this.rows.set(row.id, row);
      }
    }
  }

  /** Loads these tasks with everything above them. */
  async loadWithParents(ids: Iterable<string>): Promise<void> {
    const seen = new Set<string>();
    for (let next = [...new Set(ids)]; next.length; ) {
      await this.load(next);
      for (const id of next) seen.add(id);
      const parents = next.flatMap((id) => this.row(id)?.parentTaskId ?? []);
      next = [...new Set(parents)].filter((id) => !seen.has(id));
    }
  }

  /** The task as it is with all changes so far; null when it is gone. It has to be loaded. */
  row(id: string): TaskRow | null {
    const row = this.rows.get(id);
    if (row === undefined) throw new Error("This task was not loaded");
    return row;
  }

  /** All tasks loaded so far; later changes do not show in it. */
  loaded(): Map<string, TaskRow | null> {
    return new Map(this.rows);
  }

  /** Says that the database has brought back what was deleted under this id. */
  markRestored(deleteBatchId: string): void {
    const live = { deletedAt: null, deletedBy: null, deletedByUserId: null, deleteBatchId: null };
    for (const [id, row] of this.rows) {
      if (row?.deleteBatchId === deleteBatchId) this.rows.set(id, { ...row, ...live });
    }
  }

  change(id: string, change: TaskChange): void {
    const all = { ...change, updatedAt: this.nowIso };
    const row = this.rows.get(id);
    if (row) this.rows.set(id, { ...row, ...all });
    this.changes.set(id, { ...this.changes.get(id), ...all });
  }

  setLabels(id: string, labelIds: string[]): void {
    this.labels.set(id, labelIds);
    this.change(id, {});
  }

  setProperties(id: string, values: Record<string, unknown>): void {
    this.properties.set(id, values);
    this.change(id, {});
  }

  changeDependencies(id: string, { added, removed }: { added: string[]; removed: string[] }): void {
    for (const dependsOnId of removed) this.removedEdges.push({ taskId: id, dependsOnId });
    for (const dependsOnId of added) this.addedEdges.push({ taskId: id, dependsOnId });
    this.change(id, {});
  }

  /** Opens the questions again that completing this task had answered. */
  reopenQuestions(id: string, completedAt: string | null): void {
    this.reopened.push({ id, completedAt });
  }

  log(entry: ActivityInput): void {
    this.activity.push(entry);
  }

  async write(): Promise<void> {
    const { ctx, nowIso, changes, labels, properties, removedEdges, addedEdges, reopened, activity } = this;
    this.changes = new Map();
    this.labels = new Map();
    this.properties = new Map();
    this.removedEdges = [];
    this.addedEdges = [];
    this.reopened = [];
    this.activity = [];

    await updateTaskRows(ctx, changes);
    for (const chunk of chunks([...labels.keys()])) {
      await ctx.ws.delete(schema.taskLabels).where(inArray(schema.taskLabels.taskId, chunk));
    }
    await insertMany(
      ctx,
      schema.taskLabels,
      [...labels].flatMap(([taskId, ids]) => ids.map((labelId) => ({ taskId, labelId }))),
    );
    for (const chunk of chunks([...properties.keys()])) {
      await ctx.ws.delete(schema.taskPropertyValues).where(inArray(schema.taskPropertyValues.taskId, chunk));
    }
    await insertMany(
      ctx,
      schema.taskPropertyValues,
      [...properties].flatMap(([taskId, values]) =>
        Object.keys(values)
          .sort()
          .filter((propertyId) => values[propertyId] !== null && values[propertyId] !== undefined)
          .map((propertyId) => ({ taskId, propertyId, value: values[propertyId] })),
      ),
    );
    for (const chunk of chunks(removedEdges)) {
      await ctx.ws.execute(
        (workspaceId) => sql`
        delete from task_dependencies d
        using jsonb_to_recordset(${schema.jsonText(chunk)}::jsonb) as v("taskId" text, "dependsOnId" text)
        where d.workspace_id = ${workspaceId} and d.task_id = v."taskId" and d.depends_on_id = v."dependsOnId"
      `,
      );
    }
    for (const chunk of chunks(addedEdges)) {
      await ctx.ws
        .insert(D)
        .values(chunk.map((edge) => ({ ...edge, createdAt: nowIso })))
        .onConflictDoNothing();
    }
    await reopenQuestionsAnsweredByCompletion(ctx, reopened);
    await logActivities(ctx, activity);
  }
}
