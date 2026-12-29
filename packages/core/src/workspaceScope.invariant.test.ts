// biome-ignore-all lint/suspicious/noTemplateCurlyInString: the examples are source code kept in strings
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as schema from "@taskboard/database/schema";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";

/**
 * Reads the source of this package and fails when a service could reach another workspace: by using
 * the plain database, or by raw SQL that names a workspace table without its workspace.
 */

/** Files that may touch the plain database, and why. */
const PLAIN = new Map([
  ["ctx.ts", "makes contexts and transactions"],
  ["workspaceDb.ts", "is the guard"],
  ["accountState.ts", "runs before there is a context"],
  ["writeSlots.ts", "counts connections"],
  ["index.ts", "only passes names on"],
  ["testing.ts", "is only for tests"],
]);

/** Services not converted yet, with how many findings each has left. Lower the numbers; never add. */
const NOT_CONVERTED: Record<string, number> = {
  "services/activityFeed.ts": 5,
  "services/agentChanges.ts": 5,
  "services/bulk.ts": 60,
  "services/calendar.ts": 1,
  "services/comments.ts": 17,
  "services/completion.ts": 24,
  "services/dependencies.ts": 21,
  "services/home.ts": 10,
  "services/mentions.ts": 16,
  "services/queries.ts": 15,
  "services/questions.ts": 24,
  "services/reminders.ts": 6,
  "services/tasks.ts": 32,
};

const WORKSPACE_TABLES = new Set(
  Object.values(schema as Record<string, unknown>)
    .filter((value): value is PgTable => is(value, PgTable))
    .filter((table) => table === schema.workspaces || "workspaceId" in getTableColumns(table))
    .map((table) => getTableName(table)),
);

type Template = { line: number; text: string; expressions: string[] };

/** Splits TypeScript into code without strings and comments, and its `sql` templates. */
function read(source: string): { code: string; templates: Template[] } {
  const templates: Template[] = [];
  let code = "";
  let i = 0;
  const lineAt = (index: number) => source.slice(0, index).split("\n").length;

  function template(tagged: boolean): void {
    const found: Template = { line: lineAt(i), text: "", expressions: [] };
    i += 1;
    while (source[i] !== "`") {
      if (i >= source.length) throw new Error("unclosed template");
      if (source[i] === "\\") {
        found.text += source.slice(i, i + 2);
        i += 2;
      } else if (source.startsWith("${", i)) {
        i += 2;
        const start = i;
        plain(true);
        found.text += ` §${found.expressions.length}§ `;
        found.expressions.push(source.slice(start, i).trim());
        i += 1;
      } else found.text += source[i++];
    }
    i += 1;
    code += "``";
    if (tagged) templates.push(found);
  }

  function plain(inTemplate: boolean): void {
    let depth = 0;
    while (i < source.length) {
      const char = source[i] as string;
      if (source.startsWith("//", i)) while (i < source.length && source[i] !== "\n") i += 1;
      else if (source.startsWith("/*", i)) i = source.indexOf("*/", i) + 2;
      else if (char === '"' || char === "'") {
        const start = i++;
        while (source[i] !== char) i += source[i] === "\\" ? 2 : 1;
        i += 1;
        code += source.slice(start, i) === `${char}db${char}` ? ".db" : '""';
      } else if (char === "`") template(/\bsql\s*(<[^;(]*>)?\s*$/.test(code.slice(-300)));
      else if (char === "/" && /(^|[(,=:[!&|?{};]|\breturn)\s*$/.test(code.slice(-20))) {
        for (i += 1; source[i] !== "/"; i += 1) {
          if (source[i] === "\\") i += 1;
          else if (source[i] === "[") while (source[i] !== "]") i += source[i] === "\\" ? 2 : 1;
        }
        i += 1;
        code += '""';
      } else {
        if (char === "{") depth += 1;
        if (char === "}" && inTemplate && depth-- === 0) return;
        code += char;
        i += 1;
      }
    }
  }

  plain(false);
  return { code, templates };
}

const CLAUSE_END =
  "where|join|left|right|inner|full|cross|natural|on|group|order|having|limit|offset|set|returning|for|values|select|default";
/** What a workspace id may be compared with: the caller's own, or the column of the outer query. */
const WORKSPACE_VALUE = /^(workspaceId|ctx\.workspace\.id|(\w+\.)+workspaceId)$/;

/** Checks one level of a query, then the queries inside it. `outer` are the names it may refer to. */
function checkLevel(sql: string, expressions: string[], outer: Set<string>, problems: string[]): void {
  // Take out everything in brackets: queries are checked on their own, the rest cannot be a condition.
  const groups: string[] = [];
  let flat = "";
  for (let i = 0; i < sql.length; i += 1) {
    if (sql[i] !== "(") {
      flat += sql[i];
      continue;
    }
    let depth = 1;
    const start = i + 1;
    while (depth > 0) {
      i += 1;
      if (i >= sql.length) throw new Error("unclosed bracket");
      if (sql[i] === "(") depth += 1;
      if (sql[i] === ")") depth -= 1;
    }
    flat += ` ¤${groups.length}¤ `;
    groups.push(sql.slice(start, i));
  }

  const groupsIn = (text: string) =>
    [...text.matchAll(/¤(\d+)¤/g)].map((match) => groups[Number(match[1])] ?? "");
  const parts = flat.split(/\b(?:union(?:\s+all)?|intersect|except)\b/i);
  for (const part of parts) {
    const names = checkSelect(part, expressions, outer, groups, problems);
    const visible = new Set([...outer, ...names]);
    for (const group of groupsIn(part)) checkLevel(group, expressions, visible, problems);
  }
}

function checkSelect(
  text: string,
  expressions: string[],
  outer: Set<string>,
  groups: string[],
  problems: string[],
): Set<string> {
  const tables: { table: string; alias: string }[] = [];
  const start = /(?<!\bdistinct\s)\b(from|join|update|into|using)\s+(?!¤)/gi;
  for (const match of text.matchAll(start)) {
    const rest = text.slice(match.index + match[0].length);
    const end = rest.search(new RegExp(`\\b(${CLAUSE_END})\\b`, "i"));
    const list = (end < 0 ? rest : rest.slice(0, end)).split(",");
    for (const item of match[1]?.toLowerCase() === "from" ? list : list.slice(0, 1)) {
      const [name = "", ...others] = item
        .replaceAll('"', "")
        .replace(/\bas\b/gi, " ")
        .trim()
        .split(/\s+/);
      if (name.startsWith("§")) {
        problems.push(`names a table with \${${expressions[Number(name.slice(1, -1))]}}; write its name`);
        continue;
      }
      const table = name.toLowerCase().replace(/^public\./, "");
      if (!WORKSPACE_TABLES.has(table)) continue;
      const alias = others[0] && /^\w+$/.test(others[0]) ? others[0] : table;
      tables.push({ table, alias });
      if (match[1]?.toLowerCase() === "into") {
        const columns = groups[Number(/^¤(\d+)¤$/.exec(others.at(0) ?? "")?.[1] ?? Number.NaN)] ?? "";
        if (!/\bworkspace_id\b/.test(columns)) problems.push(`inserts into ${table} without workspace_id`);
      }
    }
    if (match[1]?.toLowerCase() === "into") tables.splice(0);
  }
  if (/\bset\b(?:(?!\bfrom\b|\bwhere\b)[\s\S])*\bworkspace_id\s*=/i.test(text))
    problems.push("changes workspace_id");

  const names = new Set(tables.map(({ alias }) => alias));
  if (!tables.length) return names;
  if (/\b(where|on)\b(?:(?!\b(?:where|join|group|order|limit|returning)\b)[\s\S])*\bor\b/i.test(text)) {
    problems.push(`has "or" beside its conditions on ${[...names].join(", ")}; put it in brackets`);
  }

  const safe = new Set<string>();
  const holds = ({ table, alias }: { table: string; alias: string }): boolean => {
    const column = table === "workspaces" ? "id" : "workspace_id";
    const own = tables.length === 1 ? `(?:${alias}\\.)?` : `${alias}\\.`;
    const conditions = [
      ...text.matchAll(
        new RegExp(`\\b(?:where|and|on)\\s+${own}${column}\\s*=\\s*(§\\d+§|\\w+\\.workspace_id\\b)`, "gi"),
      ),
      ...text.matchAll(
        new RegExp(`\\b(?:where|and|on)\\s+(\\w+\\.workspace_id)\\s*=\\s*${alias}\\.${column}\\b`, "gi"),
      ),
    ];
    return conditions.some(([, value = ""]) => {
      if (value.startsWith("§")) return WORKSPACE_VALUE.test(expressions[Number(value.slice(1, -1))] ?? "");
      const other = value.split(".")[0] ?? "";
      return other !== alias && (safe.has(other) || (outer.has(other) && !names.has(other)));
    });
  };
  for (let grown = true; grown; ) {
    grown = false;
    for (const item of tables) {
      if (safe.has(item.alias) || !holds(item)) continue;
      safe.add(item.alias);
      grown = true;
    }
  }
  for (const { table, alias } of tables) {
    if (!safe.has(alias))
      problems.push(`reads ${table}${alias === table ? "" : ` (${alias})`} without its workspace`);
  }
  return names;
}

function checkFile(name: string, source: string): string[] {
  const { code, templates } = read(source);
  const problems: string[] = [];
  if (!PLAIN.has(name)) {
    const rest = code.replaceAll("lockUsers(accountsDb(ctx)", "");
    const names = /\b(db|Db|accountsDb|plainDbOf|workspaceDb|serverDb|createCtx|openDb)\b/g;
    const withoutImports = rest.replace(/^import\b[^;]*;/gm, "");
    for (const match of withoutImports.matchAll(names)) problems.push(`uses ${match[0]}`);
    for (const _ of withoutImports.matchAll(/\bsql\s*\.\s*raw\b/g)) problems.push("uses sql.raw");
  }
  for (const { line, text, expressions } of templates) {
    const found: string[] = [];
    checkLevel(text.replace(/--[^\n]*/g, " ").replace(/'[^']*'/g, "''"), expressions, new Set(), found);
    for (const problem of found) problems.push(`line ${line} ${problem}`);
  }
  return problems;
}

/** What is wrong, by file, compared with the list of files that still have work left. */
function review(files: Map<string, string>, left: Record<string, number>): string[] {
  const out: string[] = [];
  for (const [name, source] of files) {
    const problems = checkFile(name, source);
    const allowed = left[name] ?? 0;
    if (problems.length > allowed) out.push(...problems.map((problem) => `${name}: ${problem}`));
    if (problems.length < allowed) {
      out.push(`${name}: has ${problems.length} findings left, not ${allowed}; lower its number in the list`);
    }
  }
  for (const name of Object.keys(left)) if (!files.has(name)) out.push(`${name}: is in the list but gone`);
  return out;
}

function sources(): Map<string, string> {
  const root = dirname(fileURLToPath(import.meta.url));
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts"))
    .map((entry) => join(entry.parentPath, entry.name));
  return new Map(
    files.map((file) => [relative(root, file).replaceAll("\\", "/"), readFileSync(file, "utf8")]),
  );
}

describe("workspace scope of the source", () => {
  it("reaches the database only through the workspace", () => {
    expect(review(sources(), NOT_CONVERTED)).toEqual([]);
  });
});

describe("the scan itself", () => {
  const problemsIn = (body: string) => checkFile("services/example.ts", body);
  const query = (text: string) => problemsIn(`ctx.ws.execute((workspaceId) => sql\`${text}\`);`);
  const own = "workspace_id = ${workspaceId}";

  it("reads every sql template there is", () => {
    for (const [name, source] of sources()) {
      const marks = source.match(/\bsql(<[^`;(]*>)?`/g)?.length ?? 0;
      expect(read(source).templates, name).toHaveLength(marks);
    }
  });

  it("accepts queries that name their workspace on every level", () => {
    for (const text of [
      `select id from tasks where ${own} and id = \${id}`,
      `select t.id from tasks t join boards b on b.workspace_id = t.workspace_id and b.id = t.board_id where t.${own}`,
      `with recursive d(id) as (select id from tasks where ${own} union select t.id from tasks t join d on t.parent_task_id = d.id where t.${own}) select id from d`,
      `update tasks as t set position = v.position from (values \${values}) as v(id, position) where t.${own} and t.id = v.id`,
      `insert into labels (workspace_id, id) values (\${workspaceId}, \${id})`,
      `select w.timezone from workspaces w where w.id = \${workspaceId}`,
      `select t.id from tasks t where t.${own} and (t.due_at is null or exists (select 1 from task_labels l where l.workspace_id = t.workspace_id and l.task_id = t.id))`,
      "select 1 from users u where u.id = ${userId}",
    ]) {
      expect(query(text), text).toEqual([]);
    }
    // A part of a larger query may lean on the column of the query around it.
    expect(
      problemsIn(
        "sql`exists (select 1 from boards b where b.workspace_id = ${A.workspaceId} and b.id = ${A.boardId})`",
      ),
    ).toEqual([]);
  });

  it("finds a missing workspace, also on a joined table, in a subquery and in a union", () => {
    for (const [text, problem] of [
      ["select id from tasks where id = ${id}", "reads tasks without"],
      [`select 1 from tasks t join boards b on b.id = t.board_id where t.${own}`, "reads boards (b) without"],
      [
        `select 1 from tasks t left join boards as b on b.id = t.board_id where t.${own}`,
        "reads boards (b) without",
      ],
      [`select 1 from tasks t, boards b where t.${own} and b.id = t.board_id`, "reads boards (b) without"],
      [
        `select id from tasks where ${own} and board_id in (select b.id from boards b where b.archived_at is null)`,
        "reads boards (b) without",
      ],
      [
        `with recursive d(id) as (select id from tasks where ${own} union select t.id from tasks t join d on t.parent_task_id = d.id) select id from d`,
        "reads tasks (t) without",
      ],
      [
        `select 1 from tasks t where t.${own} and exists (select 1 from tasks t where t.id = 'x')`,
        "reads tasks (t) without",
      ],
      ["update tasks set title = null where id = ${id}", "reads tasks without"],
      ["delete from tasks where id = ${id}", "reads tasks without"],
      ["insert into labels (id) values (${id})", "without workspace_id"],
      ["select 1 from workspaces w where w.slug = ${slug}", "reads workspaces (w) without"],
    ] as const) {
      expect(query(text).join(), text).toContain(problem);
    }
  });

  it("is not fooled by conditions that do not hold the workspace", () => {
    for (const [text, problem] of [
      [`select id from tasks where ${own} or id = \${id}`, 'has "or" beside'],
      [`select id from tasks where (${own} or true) and id = \${id}`, "reads tasks without"],
      [`select id from tasks where not ${own}`, "reads tasks without"],
      [`select id from tasks -- where ${own}\n where id = 'x'`, "reads tasks without"],
      ["select id from tasks where workspace_id = ${input.workspace}", "reads tasks without"],
      ["select 1 from tasks t join boards b on b.workspace_id = t.workspace_id", "reads tasks (t) without"],
      [
        `select 1 from tasks t where t.workspace_id = t.workspace_id and '${own}' = ''`,
        "reads tasks (t) without",
      ],
      [`update tasks set workspace_id = 'other' where ${own}`, "changes workspace_id"],
      ["select 1 from ${schema.tasks} where id = ${id}", "names a table with ${schema.tasks}"],
    ] as const) {
      expect(query(text).join(), text).toContain(problem);
    }
  });

  it("finds every way to the plain database", () => {
    for (const body of [
      "await ctx.db.select().from(tasks);",
      "const { db } = ctx;",
      'await ctx["db"].select();',
      "function load(connection: Db) {}",
      "listUsers(accountsDb(ctx));",
      "createCtx({ ...ctx, workspace: other });",
      "workspaceDb(connection, other).select();",
      "sql.raw(`select * from ${name}`);",
      "sql`${sql`x`} ${ctx.db}`;",
    ]) {
      expect(problemsIn(body), body).not.toEqual([]);
    }
    expect(problemsIn("await lockUsers(accountsDb(ctx), [userId]); // not ctx.db")).toEqual([]);
  });

  it("covers a new file by itself, and the list can only shrink", () => {
    const bad = "await ctx.db.select().from(tasks);";
    expect(review(new Map([["services/new.ts", bad]]), {})).toEqual(["services/new.ts: uses db"]);
    expect(review(new Map([["services/old.ts", bad]]), { "services/old.ts": 1 })).toEqual([]);
    expect(review(new Map([["services/old.ts", bad + bad]]), { "services/old.ts": 1 })).toHaveLength(2);
    expect(review(new Map([["services/old.ts", ""]]), { "services/old.ts": 1 }).join()).toContain(
      "lower its number",
    );
    expect(review(new Map(), { "services/old.ts": 1 }).join()).toContain("gone");
  });
});
