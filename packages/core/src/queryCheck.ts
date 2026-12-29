import * as schema from "@taskboard/database/schema";
import { getTableColumns, getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";

/**
 * Checks a finished SQL statement before it is sent: every workspace table in it must be held to one
 * workspace, on every level. It runs in development and in tests, on the text and values Postgres
 * would get, so it does not matter how the source put them together. It understands the SQL this
 * package writes; anything else is refused, and then the query or this check needs another look.
 */

const TABLES = Object.values(schema as Record<string, unknown>)
  .filter((value): value is PgTable => is(value, PgTable))
  .map((table) => ({ name: getTableName(table), scoped: "workspaceId" in getTableColumns(table) }));
const ALL = new Set(TABLES.map((table) => table.name));
const SCOPED = new Set(TABLES.filter((table) => table.scoped).map((table) => table.name));
/** Tables about people: only for a person whom a membership in the same query names. */
const PEOPLE = new Map([
  ["users", "id"],
  ["user_settings", "user_id"],
]);

/** Words with brackets behind them that are SQL itself, not a call. */
const BEFORE_BRACKETS = new Set(
  (
    "and any array as between by case conflict distinct else except exists filter from having in " +
    "intersect is join lateral limit not offset on or over returning select set then union using values when where"
  ).split(" "),
);

/** The functions this package calls. One that takes SQL or a table's name as text must never be here. */
const FUNCTIONS = new Set(
  (
    "coalesce count extract json_each json_typeof jsonb_array_elements jsonb_array_elements_text " +
    "jsonb_to_recordset left lower max min nullif pg_advisory_xact_lock string_agg sum to_char"
  ).split(" "),
);

type Token = { kind: "word" | "name" | "param" | "text" | "sign"; value: string } | Group;
type Group = { kind: "group"; value: "(" | "case"; tokens: Token[] };

function refuse(why: string): never {
  throw new Error(`This query is not held to its workspace: ${why}`);
}

/** Splits SQL into tokens, with brackets and `case … end` as groups. Comments and strings hold nothing. */
function read(text: string): Token[] {
  const pattern =
    /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|(?<text>(?:\be)?'(?:[^']|'')*')|"(?<name>(?:[^"]|"")+)"|\$(?<param>\d+)|(?<word>[a-z_][\w$]*)|(?<sign>::|->>|->|#>>|<>|<=|>=|!=|=>|\|\||\d[\d.]*|[^\s\w])/giy;
  const root: Group = { kind: "group", value: "(", tokens: [] };
  const open = [root];
  const top = () => open.at(-1) as Group;
  const close = (value: Group["value"]) => {
    if (open.length < 2 || top().value !== value) refuse("its brackets do not match");
    open.pop();
  };
  const enter = (value: Group["value"]) => {
    const group: Group = { kind: "group", value, tokens: [] };
    top().tokens.push(group);
    open.push(group);
  };
  for (let index = 0; index < text.length; ) {
    pattern.lastIndex = index;
    const match = pattern.exec(text);
    if (!match) refuse(`it cannot be read at "${text.slice(index, index + 20)}"`);
    index = pattern.lastIndex;
    if (match[0].startsWith("/*") && match[0].includes("/*", 2)) refuse("it has a comment in a comment");
    const { text: string, name, param, word, sign } = match.groups ?? {};
    if (string !== undefined) {
      if (/^e/i.test(string)) refuse("it has a string with escapes");
      top().tokens.push({ kind: "text", value: "" });
    } else if (name !== undefined) top().tokens.push({ kind: "name", value: name });
    else if (param !== undefined) top().tokens.push({ kind: "param", value: param });
    else if (word !== undefined) {
      const value = word.toLowerCase();
      if (value === "case") enter("case");
      else if (value === "end" && top().value === "case") close("case");
      else top().tokens.push({ kind: "word", value });
    } else if (sign === "(") enter("(");
    else if (sign === ")") close("(");
    else if (sign === "$" || sign === ";") refuse(`it has a "${sign}"`);
    else if (sign !== undefined) top().tokens.push({ kind: "sign", value: sign });
  }
  if (open.length > 1) refuse("its brackets do not match");
  return root.tokens;
}

const isWord = (token: Token | undefined, ...words: string[]): boolean =>
  token?.kind === "word" && words.includes(token.value);
const isSign = (token: Token | undefined, sign: string): boolean =>
  token?.kind === "sign" && token.value === sign;
const isGroup = (token: Token | undefined): token is Group => token?.kind === "group";
const isName = (token: Token | undefined): token is Token & { value: string } =>
  token?.kind === "name" || token?.kind === "word";
const isQuery = (tokens: Token[]): boolean =>
  isWord(tokens[0], "select", "with", "insert", "update", "delete");

function split(tokens: Token[], at: (token: Token, index: number) => boolean): Token[][] {
  const parts: Token[][] = [[]];
  tokens.forEach((token, index) => {
    if (at(token, index)) parts.push([]);
    else parts.at(-1)?.push(token);
  });
  return parts;
}
const byComma = (tokens: Token[]) => split(tokens, (token) => isSign(token, ","));

/** The conditions that all must hold, taking apart brackets; an `or` anywhere beside them voids them. */
function conditionsIn(tokens: Token[]): Token[][] {
  if (tokens.some((token) => isWord(token, "or"))) return [];
  let between = false;
  const parts = split(tokens, (token) => {
    if (isWord(token, "between")) between = true;
    if (!isWord(token, "and")) return false;
    const separates = !between;
    between = false;
    return separates;
  });
  return parts.flatMap((part) => {
    const [only] = part;
    const bracket = part.length === 1 && isGroup(only) && only.value === "(" && !isQuery(only.tokens);
    return bracket ? conditionsIn(only.tokens) : [part];
  });
}

type Column = { alias: string | undefined; column: string };
type Side = Column | { param: number };

/** A plain column or parameter, with an optional cast behind it. */
function sideOf(tokens: Token[]): Side | undefined {
  const cast = tokens.findIndex((token) => isSign(token, "::"));
  const [first, dot, last, ...rest] = cast < 0 ? tokens : tokens.slice(0, cast);
  if (first?.kind === "param" && !dot) return { param: Number(first.value) };
  if (isName(first) && !dot) return { alias: undefined, column: first.value };
  if (isName(first) && isSign(dot, ".") && isName(last) && !rest.length) {
    return { alias: first.value, column: last.value };
  }
  return undefined;
}

type Source = { table: string; alias: string };
/** What the names of the queries around this one stand for, and whether those are held already. */
type Outer = Map<string, { table: string; safe: boolean }>;

const CLAUSES = [
  "where",
  "group",
  "order",
  "having",
  "limit",
  "offset",
  "returning",
  "window",
  "for",
  "fetch",
];
const JOIN_WORDS = ["join", "inner", "left", "right", "full", "cross", "natural", "outer"];

class Checker {
  readonly ctes = new Set<string>();
  /** The words that name a table which has been held to the workspace, or refused. */
  private readonly seen = new Set<Token>();
  /** What tables and derived tables are called in the statement; only these may stand before a dot. */
  private readonly aliases = new Set<string>();
  /** Names with a list of columns in brackets behind them, which looks like a call of a function. */
  private readonly listed = new Set<Token>();
  constructor(
    readonly params: unknown[],
    readonly workspaceId: string,
  ) {}

  private isWorkspace(side: Side | undefined): boolean {
    return side !== undefined && "param" in side && this.params[side.param - 1] === this.workspaceId;
  }

  /** The whole statement: its queries, and then that no table is named anywhere else in it. */
  statement(tokens: Token[]): void {
    this.query(tokens, new Map());
    this.leavesNothingOut(tokens);
  }

  /**
   * Refuses every form of SQL the rest does not read, such as `(table tasks)`: a table's name is only
   * all right where it was seen as a table, in front of a column, or as the name something is given.
   * Functions can read tables from a text they are handed, so only the ones listed above may be called.
   */
  private leavesNothingOut(tokens: Token[]): void {
    let locks = false;
    tokens.forEach((token, index) => {
      if (isGroup(token)) {
        this.leavesNothingOut(token.tokens);
        return;
      }
      const before = tokens[index - 1];
      const after = tokens[index + 1];
      // The names after `for update of`, which are those of tables seen before.
      locks = isWord(before, "of") || (locks && (isSign(token, ",") || isSign(before, ",")));
      if (!isName(token)) return;
      const afterDot = isSign(before, ".");
      const owner = tokens[index - 2];
      if (afterDot && !(isName(owner) && this.aliases.has(owner.value))) {
        refuse(`it reads something of ${isName(owner) ? owner.value : "a value"}, which is no table here`);
      }
      if (isGroup(after) && after.value === "(" && !this.listed.has(token)) {
        const known = token.kind === "word" && !afterDot;
        if (!known || !(BEFORE_BRACKETS.has(token.value) || FUNCTIONS.has(token.value))) {
          refuse(`it calls ${token.value}, which is not in the list of functions this check knows`);
        }
      }
      if (isWord(token, "table")) refuse("it uses `table`; write `select … from`");
      if (!ALL.has(token.value) || this.seen.has(token) || afterDot) return;
      if (locks || isWord(before, "as")) return;
      if (isSign(after, ".") && this.aliases.has(token.value)) return;
      refuse(`it names ${token.value} where this check does not expect a table`);
    });
  }

  /** One query, with everything inside it. */
  private query(tokens: Token[], outer: Outer): void {
    let rest = tokens;
    if (isWord(rest[0], "with")) rest = this.with(rest.slice(1), outer);
    for (const part of split(rest, (token) => isWord(token, "union", "intersect", "except"))) {
      const level = isWord(part[0], "all") ? part.slice(1) : part;
      const [only] = level;
      if (level.length === 1 && isGroup(only) && isQuery(only.tokens)) this.query(only.tokens, outer);
      else this.level(level, outer);
    }
  }

  private with(tokens: Token[], outer: Outer): Token[] {
    let i = isWord(tokens[0], "recursive") ? 1 : 0;
    const bodies: Token[][] = [];
    for (;;) {
      const name = tokens[i++];
      if (!isName(name)) refuse("its `with` cannot be read");
      this.listed.add(name);
      if (ALL.has(name.value)) refuse(`it calls something else ${name.value}`);
      this.ctes.add(name.value);
      if (isGroup(tokens[i])) i += 1;
      const body = tokens[i + 1];
      if (!isWord(tokens[i], "as") || !isGroup(body)) refuse("its `with` cannot be read");
      bodies.push(body.tokens);
      i += 2;
      if (!isSign(tokens[i], ",")) break;
      i += 1;
    }
    for (const body of bodies) this.query(body, outer);
    return tokens.slice(i);
  }

  private level(tokens: Token[], outer: Outer): void {
    const [verb] = tokens;
    if (isWord(verb, "select")) this.select(tokens, outer);
    else if (isWord(verb, "insert")) this.insert(tokens, outer);
    else if (isWord(verb, "update", "delete")) this.change(tokens, outer);
    else refuse("it is not a select, insert, update or delete");
  }

  /** Reads `from a x join b y on … where …` from `start` and holds every table in it. */
  private sources(tokens: Token[], start: number, first: Source[], outer: Outer): Outer {
    const sources = [...first];
    const derived = new Set<string>();
    const conditions: { tokens: Token[]; only?: string }[] = [];
    let i = start;
    let side = "";
    const item = () => {
      if (isWord(tokens[i], "lateral")) i += 1;
      const token = tokens[i++];
      if (!token || (token.kind !== "name" && token.kind !== "word" && token.kind !== "group")) {
        refuse("its tables cannot be read");
      }
      const isFunction = isName(token) && isGroup(tokens[i]);
      if (isFunction) i += 1;
      if (isFunction && isWord(tokens[i], "with") && isWord(tokens[i + 1], "ordinality")) i += 2;
      if (isSign(tokens[i], ".")) refuse("it names a schema");
      if (isWord(tokens[i], "as")) i += 1;
      const next = tokens[i];
      const named = next?.kind === "name" || (next?.kind === "word" && !this.ends(next));
      const alias = named ? (next as { value: string }).value : isGroup(token) ? "" : token.value;
      if (alias) this.aliases.add(alias);
      if (named) {
        this.listed.add(next as Token);
        // A derived table may be called like a real one; it hides that here.
        if (isGroup(token) || isFunction) this.seen.add(next as Token);
        i += 1;
      }
      if (isGroup(tokens[i])) i += 1;
      if (derived.has(alias) || sources.some((source) => source.alias === alias)) {
        refuse(`it uses the name ${alias} twice`);
      }
      if (isGroup(token) || isFunction || !ALL.has(token.value)) {
        if (!isGroup(token) && !isFunction && !this.ctes.has(token.value)) {
          refuse(`it reads ${token.value}, which this check does not know`);
        }
        if (alias) derived.add(alias);
        return alias;
      }
      this.seen.add(token);
      sources.push({ table: token.value, alias });
      return alias;
    };
    const until = (stop: (token: Token) => boolean): Token[] => {
      const from = i;
      while (i < tokens.length && !stop(tokens[i] as Token)) i += 1;
      return tokens.slice(from, i);
    };
    if (start < tokens.length && !isWord(tokens[start], ...CLAUSES)) item();
    while (i < tokens.length) {
      const token = tokens[i] as Token;
      if (isSign(token, ",")) {
        i += 1;
        item();
      } else if (isWord(token, "left", "inner", "outer", "cross")) {
        side = isWord(token, "outer") ? side : (token as { value: string }).value;
        i += 1;
      } else if (isWord(token, "join")) {
        i += 1;
        const alias = item();
        if (isWord(tokens[i], "on")) {
          i += 1;
          const on = until((next) => isSign(next, ",") || isWord(next, ...JOIN_WORDS, ...CLAUSES));
          // The condition of a left join says nothing about the tables before it.
          conditions.push(side === "left" ? { tokens: on, only: alias } : { tokens: on });
        }
        side = "";
      } else if (isWord(token, "where")) {
        i += 1;
        conditions.push({ tokens: until((next) => isWord(next, ...CLAUSES)) });
      } else if (isWord(token, ...CLAUSES)) {
        // Nothing after these can name a table, except in brackets.
        break;
      } else refuse("its tables cannot be read; write its joins as `join … on …`");
    }
    // A name given here hides the same name around this query, which may be held already.
    const around: Outer = new Map([...outer].filter(([alias]) => !derived.has(alias)));
    return this.hold(sources, conditions, around);
  }

  private ends(token: Token): boolean {
    return isWord(token, "on", "set", "using", "values", "select", "default", ...JOIN_WORDS, ...CLAUSES);
  }

  /** Works out which tables the conditions hold to the workspace; every one must be. */
  private hold(sources: Source[], conditions: { tokens: Token[]; only?: string }[], outer: Outer): Outer {
    const equal = conditions.flatMap(({ tokens, only }) =>
      conditionsIn(tokens).flatMap((condition) => {
        const at = condition.findIndex((token) => isSign(token, "="));
        if (at < 0) return [];
        const sides = [sideOf(condition.slice(0, at)), sideOf(condition.slice(at + 1))] as const;
        return sides[0] && sides[1] ? [{ sides: [sides[0], sides[1]] as const, only }] : [];
      }),
    );
    const names: Outer = new Map(outer);
    for (const { table, alias } of sources) names.set(alias, { table, safe: false });
    const find = (side: Side) => {
      if ("param" in side) return undefined;
      const alias = side.alias ?? (sources.length === 1 ? sources[0]?.alias : undefined);
      return alias === undefined ? undefined : names.get(alias);
    };
    const held = ({ table, alias }: Source): boolean =>
      equal.some(({ sides, only }) => {
        if (only !== undefined && only !== alias) return false;
        return [sides, [sides[1], sides[0]] as const].some(([mine, other]) => {
          if ("param" in mine || find(mine) !== names.get(alias)) return false;
          if (mine.alias === undefined && sources.length > 1) return false;
          const named = find(other);
          const column = "param" in other ? "" : other.column;
          if (PEOPLE.has(table)) {
            const member = named?.safe && named.table === "workspace_members" && column === "user_id";
            return mine.column === PEOPLE.get(table) && member === true;
          }
          if (mine.column !== (table === "workspaces" ? "id" : "workspace_id")) return false;
          if (this.isWorkspace(other)) return true;
          const sameWorkspace = column === (named?.table === "workspaces" ? "id" : "workspace_id");
          return named !== names.get(alias) && named?.safe === true && sameWorkspace;
        });
      });
    for (let grown = true; grown; ) {
      grown = false;
      for (const source of sources) {
        const name = names.get(source.alias);
        if (!name || name.safe || !held(source)) continue;
        name.safe = true;
        grown = true;
      }
    }
    for (const { table, alias } of sources) {
      const label = alias === table ? table : `${table} (${alias})`;
      if (!SCOPED.has(table) && table !== "workspaces" && !PEOPLE.has(table)) refuse(`it uses ${table}`);
      if (!names.get(alias)?.safe) {
        refuse(`nothing holds ${label} to it; compare its workspace_id with \`=\`, not beside an \`or\``);
      }
    }
    return names;
  }

  private select(tokens: Token[], outer: Outer): void {
    if (tokens.some((token) => isWord(token, "into"))) refuse("it makes a table with `select … into`");
    const from = this.indexOfFrom(tokens);
    const names = from < 0 ? outer : this.sources(tokens, from + 1, [], outer);
    this.inside(tokens, names);
  }

  private indexOfFrom(tokens: Token[]): number {
    return tokens.findIndex(
      (token, index) => isWord(token, "from") && !isWord(tokens[index - 1], "distinct"),
    );
  }

  private change(tokens: Token[], outer: Outer): void {
    const isUpdate = isWord(tokens[0], "update");
    const start = isUpdate ? 1 : 2;
    const target = tokens[start];
    if (!isName(target) || !ALL.has(target.value)) refuse("the table it changes cannot be read");
    if (!SCOPED.has(target.value)) refuse(`it changes ${target.value}`);
    this.seen.add(target);
    let i = start + 1;
    if (isWord(tokens[i], "as")) i += 1;
    const next = tokens[i];
    const named = next?.kind === "name" || (next?.kind === "word" && !this.ends(next));
    const first = { table: target.value, alias: named ? (next as { value: string }).value : target.value };
    this.aliases.add(first.alias);
    if (named) i += 1;
    if (isUpdate) {
      if (!isWord(tokens[i], "set")) refuse("the table it changes cannot be read");
      const end = tokens.findIndex(
        (token, index) =>
          index > i && isWord(token, "from", "where") && !isWord(tokens[index - 1], "distinct"),
      );
      this.keepsWorkspace(tokens.slice(i + 1, end < 0 ? undefined : end));
      i = end < 0 ? tokens.length : end;
      if (isWord(tokens[i], "from")) i += 1;
    } else if (isWord(tokens[i], "using")) i += 1;
    this.inside(tokens, this.sources(tokens, i, [first], outer));
  }

  private keepsWorkspace(set: Token[]): void {
    for (const part of byComma(set)) {
      const target = part.slice(
        0,
        part.findIndex((token) => isSign(token, "=")),
      );
      if (target.length !== 1 || !isName(target[0])) refuse("what it sets cannot be read");
      if (target[0].value === "workspace_id") refuse("it changes workspace_id");
    }
  }

  private insert(tokens: Token[], outer: Outer): void {
    const [, into, table, columns, ...rest] = tokens;
    if (!isWord(into, "into") || !isName(table) || !SCOPED.has(table.value))
      refuse("it adds to an unknown table");
    this.seen.add(table);
    this.listed.add(table);
    this.aliases.add(table.value).add("excluded");
    if (!isGroup(columns)) refuse(`it does not name the columns of ${table.value}`);
    const at = byComma(columns.tokens).findIndex(
      ([column, more]) => isName(column) && column.value === "workspace_id" && !more,
    );
    if (at < 0) refuse(`it adds to ${table.value} without workspace_id`);
    const conflict = rest.findIndex(
      (token, index) => isWord(token, "on") && isWord(rest[index + 1], "conflict"),
    );
    const returning = rest.findIndex((token) => isWord(token, "returning"));
    const ends = [conflict, returning].filter((index) => index >= 0);
    const source = rest.slice(0, ends.length ? Math.min(...ends) : undefined);
    if (isWord(source[0], "values")) {
      for (const [row, more] of byComma(source.slice(1))) {
        const value = isGroup(row) && !more ? byComma(row.tokens)[at] : undefined;
        if (!value || !this.isWorkspace(sideOf(value))) refuse(`it adds to another ${table.value}`);
      }
    } else if (isWord(source[0], "select")) {
      const from = this.indexOfFrom(source);
      const value = byComma(source.slice(1, from < 0 ? undefined : from))[at];
      if (!value || !this.isWorkspace(sideOf(value))) refuse(`it adds to another ${table.value}`);
      this.select(source, outer);
    } else refuse("what it adds cannot be read");
    const names: Outer = new Map(outer).set(table.value, { table: table.value, safe: true });
    if (conflict >= 0) {
      const clause = rest.slice(conflict + 2, returning > conflict ? returning : undefined);
      const set = clause.findIndex((token) => isWord(token, "set"));
      if (set >= 0) {
        const [target] = clause;
        const keys = isGroup(target) ? byComma(target.tokens) : [];
        if (!keys.some(([key]) => isName(key) && key.value === "workspace_id")) {
          refuse(`it may change a row of another ${table.value}: name workspace_id in the conflict`);
        }
        const where = clause.findIndex((token, index) => index > set && isWord(token, "where"));
        this.keepsWorkspace(clause.slice(set + 1, where < 0 ? undefined : where));
      }
    }
    this.inside(rest, names);
  }

  /** Checks the queries in brackets. */
  private inside(tokens: Token[], names: Outer): void {
    for (const token of tokens) {
      if (!isGroup(token)) continue;
      if (token.value === "(" && isQuery(token.tokens)) this.query(token.tokens, names);
      else this.inside(token.tokens, names);
    }
  }
}

/** Throws unless every part of the statement stays in the workspace. */
export function checkWorkspaceQuery(text: string, params: unknown[], workspaceId: string): void {
  const tokens = read(text);
  const [first] = tokens;
  const wrapped = tokens.length === 1 && isGroup(first) ? first.tokens : tokens;
  new Checker(params, workspaceId).statement(wrapped);
}

/** Throws when a statement that is about accounts names a table of a workspace. */
export function checkServerQuery(text: string): void {
  const visit = (tokens: Token[]): void => {
    for (const token of tokens) {
      if (isGroup(token)) visit(token.tokens);
      else if (isName(token) && (SCOPED.has(token.value) || token.value === "workspaces")) {
        throw new Error(`${token.value} belongs to a workspace; use ctx.ws`);
      }
    }
  };
  visit(read(text));
}
