import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Services reach the database only through `ctx.ws` and `ctx.server`, which check every statement (see
 * `queryCheck.ts`). This keeps the plain database out of their hands, by what a file may import.
 */

/** Files that work with the plain database, and why. */
const PLAIN = new Map([
  ["ctx.ts", "makes contexts and transactions"],
  ["workspaceDb.ts", "is the guard"],
  ["accountState.ts", "runs before there is a context, and finds out which workspace it will be"],
  ["ownSettings.ts", "is about a person, in whatever workspace or none"],
  ["writeSlots.ts", "counts connections"],
  ["index.ts", "only passes names on"],
  ["testing.ts", "is only for tests"],
  ["raceTesting.ts", "is only for tests"],
]);

/** What everybody else may import. For a module with names behind it, only those. */
const ALLOWED = new Map<string, string[] | undefined>([
  ["node:crypto", undefined],
  ["zod", undefined],
  ["drizzle-orm", undefined],
  ["drizzle-orm/pg-core", undefined],
  ["@taskboard/database/schema", undefined],
  ["@taskboard/database", ["dbErrorCode"]],
  [
    "@taskboard/platform",
    ["canManageMember", "idempotencyConflict", "idempotencyGone", "requestHashOf", "type UserRole"],
  ],
  ["@taskboard/platform/errors", undefined],
  ["@taskboard/platform/timezone", undefined],
  ["@taskboard/platform/roles", undefined],
  ["@taskboard/platform/slugs", undefined],
  ["ctx", ["type Ctx", "tx", "snapshot", "emitChange", "StartOver", "txLocks", "lockAccounts", "asServer"]],
  ["workspaceDb", ["type NewRow"]],
]);

/** What only `storage/` may import besides: it alone reaches the disk and the bucket. */
const FOR_STORAGE = new Set(["node:fs/promises", "node:path", "node:stream", "aws4fetch"]);

/** Why a file may not have these imports or this code; empty when it may. */
function problemsIn(source: string, name = ""): string[] {
  const problems: string[] = [];
  const statement = /^(?:import|export)\b([^;"'`]*?)\bfrom\s*["']([^"']+)["']/gm;
  let imports = 0;
  for (const [, clause = "", from = ""] of source.matchAll(statement)) {
    imports += 1;
    const own = from.startsWith(".") ? from.replace(/^.*\//, "") : from;
    if (from.startsWith(".") && !ALLOWED.has(own)) continue;
    if (name.startsWith("storage/") && FOR_STORAGE.has(own)) continue;
    if (!ALLOWED.has(own)) {
      problems.push(`imports ${from}`);
      continue;
    }
    const names = ALLOWED.get(own);
    if (!names) continue;
    const typeOnly = /^\s*type\b/.test(clause);
    const list = /\{([^}]*)\}/.exec(clause)?.[1];
    if (list === undefined || /\*/.test(clause)) problems.push(`imports all of ${from}`);
    for (const item of (list ?? "").split(",").map((name) => name.trim().replace(/\s+/g, " "))) {
      if (!item) continue;
      const name = `${typeOnly ? "type " : ""}${item.replace(/ as .*/, "")}`;
      if (!names.includes(name) && !names.includes(name.replace(/^type /, ""))) {
        problems.push(`imports ${name} from ${from}`);
      }
    }
  }
  const code = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  // Every `import` and every `from "…"` must be one of those read above.
  const starts = code.match(/^\s*import\b(?!\s*\()/gm)?.length ?? 0;
  const ends = code.match(/\bfrom\s*["'][^"'\s]+["']/g)?.length ?? 0;
  if (starts > imports || ends !== imports) problems.push("has an import this test cannot read");
  for (const [found] of code.matchAll(/\bimport\s*\(|\brequire\s*\(|\bgetBuiltinModule\b|\.\s*raw\s*\(/g)) {
    problems.push(`uses ${found.replace(/\s/g, "")}`);
  }
  return problems;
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

describe("the plain database", () => {
  it("is out of reach for every service", () => {
    const found = [...sources()]
      .filter(([name]) => !PLAIN.has(name))
      .flatMap(([name, source]) => problemsIn(source, name).map((problem) => `${name} ${problem}`));
    expect(found).toEqual([]);
    for (const name of PLAIN.keys()) expect([...sources().keys()]).toContain(name);
  });

  it("leaves the disk and the network to the storage", () => {
    for (const module of FOR_STORAGE) {
      const source = `import { x } from "${module}";`;
      expect(problemsIn(source, "storage/local.ts")).toEqual([]);
      for (const name of ["services/files.ts", "files/fileName.ts", "storage.ts"]) {
        expect(problemsIn(source, name), name).toEqual([`imports ${module}`]);
      }
    }
  });

  it("cannot be imported some other way", () => {
    for (const source of [
      'import { type Ctx, accountsDb } from "../ctx";',
      'import { createCtx as again } from "../ctx";',
      'import * as context from "../ctx";',
      'import context from "../ctx";',
      'export * from "../ctx";',
      'export { accountsDb } from "../ctx";',
      'import { workspaceDb } from "../workspaceDb";',
      'import type { Db } from "@taskboard/database";',
      'import { openDb } from "@taskboard/database";',
      'import { lockUsers } from "@taskboard/platform";',
      'import pg from "pg";',
      'import { drizzle } from "drizzle-orm/node-postgres";',
      'import "../testing";',
      'const { accountsDb } = await import("../ctx");',
      'const { accountsDb } = require("../ctx");',
      "sql.raw(`select 1`);",
      "q\n  .raw(text);",
    ]) {
      expect(problemsIn(source), source).not.toEqual([]);
    }
    expect(problemsIn('import { type Ctx, tx } from "../ctx";\n// sql.raw( is only a comment')).toEqual([]);
  });
});
