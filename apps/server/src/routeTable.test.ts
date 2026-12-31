import { randomUUID } from "node:crypto";
import type { Db } from "@taskboard/core";
import { setWorkspaceArchived } from "@taskboard/platform";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "./app";
import { EventHub } from "./events";
import {
  contents,
  missing,
  namedIn,
  type Refs,
  type TwoWorkspaces,
  twoWorkspaces,
  withOneFrom,
} from "./test-two-workspaces";
import { addAccount, sessionInit } from "./test-util";

/**
 * Every address of the API, taken from the server itself, tried across two workspaces with different
 * people but the same names, keys and numbers. A new address fails here until it has a case.
 */

const PASSWORD = "correct horse";
const IN = "/api/v1/workspaces/:workspace";
type App = Awaited<ReturnType<typeof createApp>>;

type Case = {
  /** Which thing the `:id` of the address is. */
  id?: keyof Refs;
  query?: (r: Refs) => string;
  body?: (r: Refs) => unknown;
  headers?: Record<string, string>;
  /** Other requests to the same address, for things that do not fit into one. */
  also?: Pick<Case, "query" | "body" | "quiet">[];
  /** Takes things away, where one that is not there is no mistake and gives the same answer. */
  quiet?: true;
  /** Works for a member's session only, not for a key. */
  sessionOnly?: true;
  /** What still works while the workspace is archived. */
  inArchived?: true;
};

const own = (more: Case = {}): Case => ({ ...more, sessionOnly: true });

/** Below /workspaces/:workspace, by method and the rest of the address. */
const CASES: Record<string, Case> = {
  "GET ": { inArchived: true },
  "PATCH ": own({ body: () => ({ name: "Renamed" }) }),
  "POST /archive": own({ inArchived: true }),
  "POST /unarchive": own({ inArchived: true }),
  "POST /owner": own({ body: (r) => ({ userId: r.member }) }),
  "POST /leave": own({ inArchived: true }),
  "GET /members": {},
  "PATCH /members/:id": own({ id: "member", body: () => ({ role: "admin" }) }),
  "DELETE /members/:id": own({ id: "member" }),
  "GET /invites": own(),
  "POST /invites": own({ body: () => ({ role: "member" }) }),
  "DELETE /invites/:id": own({ id: "invite" }),
  "GET /settings": {},
  "PATCH /settings": own({ body: (r) => ({ personal: { defaultBoardId: r.board2 } }) }),
  "GET /tokens": own({ query: () => "all=true" }),
  "POST /tokens": own({ body: () => ({ name: "another" }) }),
  "DELETE /tokens/:id": own({ id: "token" }),
  "GET /events": {},
  "GET /boards": { query: () => "includeArchived=true" },
  "POST /boards": { body: () => ({ name: "New" }) },
  "POST /boards/reorder": { body: (r) => ({ ids: [r.board2, r.board] }) },
  "GET /boards/:id": { id: "board" },
  "PATCH /boards/:id": { id: "board", body: () => ({ name: "Renamed" }) },
  "DELETE /boards/:id": { id: "board2" },
  "POST /boards/:id/restore": { id: "goneBoard" },
  "POST /boards/:id/archive": { id: "board2" },
  "POST /boards/:id/unarchive": { id: "archivedBoard" },
  "POST /boards/:id/default": own({ id: "board2" }),
  "POST /boards/:id/star": own({ id: "board", body: () => ({ starred: true }) }),
  "GET /boards/:id/cards": {
    id: "board",
    query: (r) => `labelId=${r.label}`,
    also: [
      { query: (r) => `includeSubtasks=true&assigneeId=${r.member}` },
      { query: (r) => `property=${r.property}&propertyOp=is_empty` },
      { query: (r) => `sortByProperty=${r.property}` },
    ],
  },
  "GET /boards/:id/stages": { id: "board" },
  "POST /boards/:id/stages": { id: "board", body: () => ({ name: "New" }) },
  "POST /boards/:id/stages/reorder": { id: "board", body: (r) => ({ ids: [r.stage2, r.stage, r.stage3] }) },
  "PATCH /stages/:id": { id: "stage", body: () => ({ name: "Renamed" }) },
  "DELETE /stages/:id": { id: "stage", body: (r) => ({ moveTo: r.stage2 }) },
  "POST /stages/:id/restore": { id: "goneStage" },
  "GET /boards/:id/labels": { id: "board" },
  "POST /boards/:id/labels": { id: "board", body: () => ({ name: "New" }) },
  "PATCH /labels/:id": { id: "label", body: () => ({ name: "Renamed" }) },
  "DELETE /labels/:id": { id: "label" },
  "GET /boards/:id/properties": { id: "board" },
  "POST /boards/:id/properties": { id: "board", body: () => ({ name: "New", type: "text" }) },
  "POST /boards/:id/properties/reorder": { id: "board", body: (r) => ({ ids: [r.property] }) },
  "PATCH /properties/:id": { id: "property", body: () => ({ name: "Renamed" }) },
  "DELETE /properties/:id": { id: "property" },
  "GET /tasks": {
    query: (r) => `boardId=${r.board}&stageId=${r.stage}&labelId=${r.label}`,
    also: [
      { query: (r) => `assigneeId=${r.member}` },
      { query: (r) => `parentTaskId=${r.task}` },
      { query: (r) => `boardId=${r.board}&property=${r.property}&propertyOp=is_empty` },
      { query: (r) => `boardId=${r.board}&sortByProperty=${r.property}` },
    ],
  },
  "POST /tasks": {
    body: (r) => ({
      title: "New",
      boardId: r.board,
      stageId: r.stage,
      labelIds: [r.label],
      assigneeId: r.member,
      properties: { [r.property]: "L" },
      dependsOn: [r.task],
    }),
    also: [{ body: (r) => ({ title: "New", parentTaskId: r.task }) }],
  },
  "POST /tasks/reorder": {
    body: (r) => ({ ids: [r.task2, r.task], stageId: r.stage }),
    also: [{ body: (r) => ({ ids: [r.child2, r.child], parentTaskId: r.task }) }],
  },
  "POST /tasks/bulk": {
    body: (r) => ({
      ids: [r.task, r.child],
      stageId: r.stage2,
      assigneeId: r.member,
      addLabelIds: [r.label],
      dependsOn: [r.task2],
    }),
    also: [
      { body: (r) => ({ ids: [r.task2], boardId: r.board2 }) },
      { body: (r) => ({ ids: [r.task2], addDependsOn: [r.task] }) },
      { body: (r) => ({ ids: [r.task], removeLabelIds: [r.label] }), quiet: true },
      { body: (r) => ({ ids: [r.child2], removeDependsOn: [r.task2] }), quiet: true },
    ],
  },
  "GET /tasks/:idOrKey": { id: "task" },
  "PATCH /tasks/:idOrKey": {
    id: "child2",
    body: (r) => ({
      assigneeId: r.member,
      parentTaskId: r.task2,
      properties: { [r.property]: "L" },
      dependsOn: [r.child],
    }),
    also: [
      { body: (r) => ({ addDependsOn: [r.child] }) },
      { body: (r) => ({ removeDependsOn: [r.task2] }) },
      { body: (r) => ({ parentTaskId: null, boardId: r.board, stageId: r.stage2 }) },
      { body: (r) => ({ assigneeId: null, undo: { assigneeId: r.member } }) },
      { body: (r) => ({ labelIds: [r.label] }) },
      { body: (r) => ({ addLabelIds: [r.label] }) },
      { body: (r) => ({ removeLabelIds: [r.label] }), quiet: true },
      { body: (r) => ({ title: "Renamed", expected: { boardId: r.board, assigneeId: r.member } }) },
    ],
  },
  "DELETE /tasks/:idOrKey": { id: "task" },
  "POST /tasks/:idOrKey/move": {
    id: "task",
    body: (r) => ({ boardId: r.board, stageId: r.stage, afterId: r.task2 }),
    also: [
      { body: (r) => ({ stageId: r.stage, beforeId: r.task2 }) },
      { body: (r) => ({ parentTaskId: r.task2 }) },
    ],
  },
  "POST /tasks/:idOrKey/move-to-day": { id: "task", body: () => ({ day: "2026-12-30" }) },
  "PUT /tasks/:idOrKey/labels": { id: "task", body: (r) => ({ labelIds: [r.label] }) },
  "GET /tasks/:idOrKey/agent-prompt": { id: "task" },
  "GET /tasks/:idOrKey/subtasks": { id: "task" },
  "GET /tasks/:idOrKey/tree": { id: "task" },
  "GET /tasks/:idOrKey/breadcrumb": { id: "child" },
  "POST /tasks/:idOrKey/complete": { id: "task", body: () => ({}) },
  "POST /tasks/:idOrKey/reopen": { id: "task", body: (r) => ({ ids: [r.child] }) },
  "POST /tasks/:idOrKey/duplicate": { id: "task" },
  "POST /tasks/:idOrKey/restore": { id: "gone" },
  "POST /tasks/:idOrKey/files": { id: "task", body: () => "Hi", headers: { "X-Filename": "a.txt" } },
  "POST /tasks/:idOrKey/attachments": { id: "task2", body: (r) => ({ fileId: r.file }) },
  "DELETE /attachments/:id": { id: "attachment" },
  "POST /attachments/:id/restore": { id: "goneAttachment" },
  "GET /tasks/:idOrKey/comments": { id: "task" },
  "POST /tasks/:idOrKey/comments": { id: "task", body: () => ({ body: "Hi" }) },
  "PATCH /comments/:id": own({ id: "ownComment", body: () => ({ body: "Changed" }) }),
  "DELETE /comments/:id": { id: "comment" },
  "POST /comments/:id/restore": { id: "goneComment" },
  "POST /comments/:id/dismiss": own({ id: "question" }),
  "POST /comments/:id/undismiss": own({ id: "question" }),
  "POST /reminders/confirm": own({ body: (r) => ({ ids: [r.child] }) }),
  "POST /assignments/seen": own({ body: (r) => ({ ids: [r.child] }) }),
  "POST /batches/:id/undo": { id: "batch" },
  "GET /activity": {
    query: (r) => `taskId=${r.task}`,
    also: [{ query: (r) => `boardId=${r.board}` }],
  },
  "GET /activity/unseen": {},
  "GET /calendar": { query: (r) => `from=2026-12-01&to=2026-12-31&assigneeId=${r.member}` },
  "GET /home": {},
  "GET /agent-changes": {},
  "POST /agent-changes/seen": own({ body: () => ({ at: "2026-12-29T00:00:00.000Z" }) }),
  "GET /trash": {},
  "POST /trash/:batchId/restore": { id: "gone" },
};

/** The addresses that take nothing from a workspace; every other case has to name something of it. */
const TAKE_NOTHING = new Set([
  "GET ",
  "PATCH ",
  "POST /archive",
  "POST /unarchive",
  "POST /leave",
  "GET /members",
  "GET /invites",
  "POST /invites",
  "GET /settings",
  "GET /tokens",
  "POST /tokens",
  "GET /events",
  "GET /boards",
  "POST /boards",
  "GET /activity/unseen",
  "GET /home",
  "GET /agent-changes",
  "POST /agent-changes/seen",
  "GET /trash",
]);

/** Work without a workspace: for anybody, or with "session" for whoever is signed in. */
const ACCOUNT: Record<string, "anybody" | "session" | "key"> = {
  "GET /auth/setup": "anybody",
  "POST /auth/setup": "anybody",
  "POST /auth/login": "anybody",
  "POST /auth/link": "anybody",
  "POST /auth/link/accept": "anybody",
  "POST /auth/password": "session",
  "POST /auth/username": "session",
  "POST /auth/email": "session",
  "POST /auth/logout": "key",
  "GET /auth/me": "key",
  "GET /settings": "key",
  "PATCH /settings": "session",
  "GET /workspaces": "key",
};

/** In a workspace without saying in which one; `files.test.ts` tries it for everybody. */
const BY_ID = ["GET /files/:id"];

/** For the server's owner and admins; the body only has to be a valid one. */
const SERVER: Record<string, (r: { user: string; workspace: string; link: string }) => [string, unknown?]> = {
  "GET /server/accounts": () => [""],
  "POST /server/accounts": () => [
    "",
    { username: "typed", email: "typed@example.com", password: "new password", workspace: "main" },
  ],
  "PATCH /server/accounts/:id": (r) => [r.user, { username: "renamed" }],
  "POST /server/accounts/:id/password": (r) => [r.user, { password: "new password" }],
  "GET /server/reset-links": () => [""],
  "POST /server/reset-links": (r) => ["", { userId: r.user }],
  "DELETE /server/reset-links/:id": (r) => [r.link],
  "GET /server/workspaces": () => [""],
  "POST /server/workspaces": () => ["", { name: "Third", slug: "third" }],
  "PATCH /server/workspaces/:id": (r) => [r.workspace, { slug: "elsewhere" }],
  "GET /server/workspaces/:id/owner-candidates": (r) => [r.workspace],
  "POST /server/workspaces/:id/owner": (r) => [r.workspace, { userId: r.user }],
};

let world: TwoWorkspaces;
let app: App;
let db: Db;
let cookies: TwoWorkspaces["cookies"];
let keys: TwoWorkspaces["keys"];
let ids: TwoWorkspaces["ids"];
let main: Refs;
let other: Refs;
beforeAll(async () => {
  world = await twoWorkspaces();
  ({ app, db, cookies, keys, ids, main, other } = world);
}, 30_000);

const routes = async (): Promise<string[]> => {
  const all = (await createApp({ db, events: new EventHub() })).routes
    .filter((route) => route.method !== "ALL" && route.path.startsWith("/api/v1"))
    .map((route) => `${route.method} ${route.path.replace(/\/$/, "")}`);
  return [...new Set(all)];
};

type Who = { cookie: string } | { key: string } | null;

async function call(
  target: App,
  who: Who,
  workspace: string,
  name: string,
  refs: Refs,
  item: Case = CASES[name] ?? {},
) {
  const [method = "GET", rest = ""] = name.split(" ");
  const path = rest.replace(/:\w+/, item.id ? refs[item.id] : "none");
  const query = item.query ? `?${item.query(refs)}` : "";
  const body = item.body?.(refs);
  const init = sessionInit(who && "cookie" in who ? who.cookie : "", method, body);
  const headers = { ...(init.headers as Record<string, string>), ...item.headers };
  if (who && "key" in who) {
    delete headers.Cookie;
    headers.Authorization = `Bearer ${who.key}`;
  }
  const batch =
    item.id === "gone" && rest.startsWith("/trash") ? path.replace(/trash\//, "trash/task:") : path;
  const res = await target.request(`/api/v1/workspaces/${workspace}${batch}${query}`, { ...init, headers });
  if (res.headers.get("content-type")?.includes("event-stream")) {
    await res.body?.cancel();
    return { status: res.status, text: "stream", headers: res.headers };
  }
  return { status: res.status, text: await res.text(), headers: res.headers };
}

/** The answer without what differs every time. */
const plain = ({ status, text }: { status: number; text: string }) =>
  `${status} ${text
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "#")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "@")
    .replace(/\(request [0-9a-f]+\)/g, "(request)")
    .replace(/tb_[\w-]+|#[\w-]{43}|"prefix":"[^"]*"/g, "§")}`;

const takenBack = (run: (app: App, db: Db) => Promise<void>) => world.takenBack(run);

vi.setConfig({ testTimeout: 40_000 });

/** Every request of a case: the first one, and the others to the same address. */
const requestsOf = (item: Case): Case[] => [
  item,
  ...(item.also ?? []).map((more) => ({ id: item.id, ...more })),
];

/** What a request names, in the order in which `call` asks for it. */
const thingsIn = (item: Case) => namedIn((r) => [item.id && r[item.id], item.query?.(r), item.body?.(r)]);

/** Why a case would prove nothing: it names no thing of a workspace, or naming one changes no answer. */
async function emptyBecause(name: string, item: Case): Promise<string[]> {
  const problems: string[] = [];
  if (/:/.test(name) && !item.id) problems.push(`${name}: does not say what the id is`);
  if (TAKE_NOTHING.has(name)) return problems;
  for (const request of requestsOf(item)) {
    const things = thingsIn(request);
    if (!things.length) {
      problems.push(`${name}: names nothing of the workspace`);
      continue;
    }
    const answers: string[] = [];
    for (const refs of [other, ...things.map((_, place) => withOneFrom(other, missing, place))]) {
      await takenBack(async (app) => {
        answers.push(plain(await call(app, { cookie: cookies.robin }, "other", name, refs, request)));
      });
    }
    const [right, ...wrong] = answers;
    if (!right?.startsWith("2")) problems.push(`${name}: is refused with everything right: ${right}`);
    if (request.quiet) continue;
    for (const [place, answer] of wrong.entries()) {
      if (answer === right)
        problems.push(`${name}: answers the same for a missing ${things[place]}: ${right}`);
    }
  }
  return problems;
}

describe("the addresses of the API", () => {
  it("all have a case here", async () => {
    const known = [
      ...Object.keys(CASES).map((name) => name.replace(" ", ` ${IN}`)),
      ...[...Object.keys(ACCOUNT), ...Object.keys(SERVER), ...BY_ID].map((name) =>
        name.replace(" ", " /api/v1"),
      ),
    ];
    expect((await routes()).sort()).toEqual(known.sort());
  });

  it("have a case that proves something, and a case without content would be noticed", async () => {
    const wrong: string[] = [];
    for (const [name, item] of Object.entries(CASES)) wrong.push(...(await emptyBecause(name, item)));
    expect(wrong).toEqual([]);
    expect(Object.keys(CASES)).toEqual(expect.arrayContaining([...TAKE_NOTHING]));

    // The same cases, deliberately emptied: not one gets through.
    const unnoticed: string[] = [];
    for (const name of Object.keys(CASES)) {
      if (!TAKE_NOTHING.has(name) && !(await emptyBecause(name, {})).length) unnoticed.push(name);
    }
    expect(unnoticed).toEqual([]);
    expect(await emptyBecause("POST /tasks/bulk", {})).toEqual([
      "POST /tasks/bulk: names nothing of the workspace",
    ]);
    expect(await emptyBecause("GET /tasks/:idOrKey", {})).toEqual([
      "GET /tasks/:idOrKey: does not say what the id is",
      "GET /tasks/:idOrKey: names nothing of the workspace",
    ]);
    // Naming something is not enough when the server never looks at it.
    const idle: Case = { query: (r) => `nothing=${r.task}` };
    expect((await emptyBecause("POST /tasks/reorder", idle)).join()).toContain("answers the same");
  });

  it("answer outsiders the same as for a workspace that does not exist, whatever they ask", async () => {
    const before = await contents(db, ids.main);
    const wrong: string[] = [];
    for (const name of Object.keys(CASES)) {
      for (const who of [{ cookie: cookies.robin }, { cookie: cookies.sky }, { key: keys.other }]) {
        const nowhere = await call(app, who, "nowhere", name, main);
        if (nowhere.status !== 404) wrong.push(`${name}: ${nowhere.status}`);
        for (const ref of ["main", "MAIN", ids.main]) {
          const found = await call(app, who, ref, name, main);
          if (found.status !== nowhere.status || found.text !== nowhere.text) {
            wrong.push(`${name} at ${ref}: ${found.status} ${found.text}`);
          }
        }
      }
      const nobody = await call(app, null, "main", name, main);
      if (nobody.status !== 401) wrong.push(`${name} without signing in: ${nobody.status}`);
      const session = await call(app, { cookie: cookies.alex }, "_self", name, main);
      if (session.status !== 404) wrong.push(`${name} at _self with a session: ${session.status}`);
    }
    expect(wrong).toEqual([]);
    expect(await contents(db, ids.main)).toBe(before);
  });

  it.each(["person", "key"])(
    "treat each thing of another workspace like one that does not exist, next to things that are right: for a %s",
    async (kind) => {
      const who = kind === "key" ? { key: keys.other } : { cookie: cookies.robin };
      const wrong: string[] = [];
      const before = await contents(db, ids.main);
      for (const [name, item] of Object.entries(CASES)) {
        // A key is refused before anything is looked at.
        if (item.sessionOnly && kind === "key") continue;
        for (const request of requestsOf(item)) {
          for (const [place, thing] of thingsIn(request).entries()) {
            const at = `${name} with another ${thing}`;
            const answers: string[] = [];
            for (const from of [main, missing]) {
              // Each from the same state, since some of them go through.
              await takenBack(async (app, db) => {
                const refs = withOneFrom(other, from, place);
                answers.push(plain(await call(app, who, "other", name, refs, request)));
                if ((await contents(db, ids.main)) !== before) wrong.push(`${at} changes main`);
              });
            }
            const [foreign = "", none] = answers;
            if (foreign !== none) wrong.push(`${at}: ${foreign} / ${none}`);
            // The database refuses both alike when nothing before it does; that is a missing check.
            if (foreign.startsWith("5")) wrong.push(`${at} is not checked: ${foreign}`);
            if (/of main|Web main/.test(foreign)) wrong.push(`${at} shows something: ${foreign}`);
          }
        }
      }
      expect(wrong).toEqual([]);
    },
  );

  it("work for the people and keys of the workspace, by its address and its id", async () => {
    const wrong: string[] = [];
    for (const [name, item] of Object.entries(CASES)) {
      const attempts: [Who, string, boolean][] = [
        [{ cookie: cookies.robin }, "other", true],
        [{ cookie: cookies.robin }, ids.other, true],
        [{ key: keys.other }, "_self", !item.sessionOnly],
        [{ key: keys.other }, "other", !item.sessionOnly],
      ];
      for (const [who, ref, allowed] of attempts) {
        // An owner cannot leave; a member can.
        const actual = name === "POST /leave" && who && "cookie" in who ? { cookie: cookies.sky } : who;
        await takenBack(async (app) => {
          const answer = await call(app, actual, ref, name, other);
          const fine = allowed ? answer.status < 300 : answer.status === 403;
          if (!fine) wrong.push(`${name} at ${ref}: ${answer.status} ${answer.text.slice(0, 200)}`);
        });
      }
    }
    expect(wrong).toEqual([]);
  });

  it("are kept by no cache, and show no count that all workspaces share", async () => {
    const wrong: string[] = [];
    /** The answer with everything in it that is only written in another way. */
    const readable = (text: string) =>
      text + (text.match(/[\w-]{16,}/g) ?? []).map((part) => Buffer.from(part, "base64url")).join(" ");
    await takenBack(async (_, db) => {
      // From here on every such count is a number that is easy to find.
      for (const table of ["task_activity", "task_comments", "task_mentions", "file_refs"]) {
        await db.execute(`alter table ${table} alter column seq restart with 77000000001`);
      }
      const { rows } = await db.execute("select sequencename from pg_sequences where schemaname = 'public'");
      expect(rows).toHaveLength(4);
      const inside = await createApp({ db, events: new EventHub(), files: world.files });
      const owner = { cookie: cookies.robin };
      for (const body of ["One @WEB-2", "Two"]) {
        const comment = { id: "task", body: () => ({ body, needsAnswer: true }) } as const;
        await call(inside, { key: keys.other }, "_self", "POST /tasks/:idOrKey/comments", other, comment);
        await call(inside, owner, "other", "PATCH /tasks/:idOrKey", other, {
          id: body === "Two" ? "task2" : "task",
          body: () => ({ title: body, notes: `${body} @WEB-1` }),
        });
      }
      const [{ seq } = { seq: "0" }] = (
        await db.execute<{ seq: string }>("select max(seq) seq from task_activity")
      ).rows;
      expect(Number(seq)).toBeGreaterThan(77_000_000_000);

      const more: [string, Case][] = [
        ["GET /activity", { query: () => "limit=1" }],
        ["GET /activity", { query: () => "limit=1&actor=agents" }],
      ];
      for (const [name, item] of [...Object.entries(CASES), ...more]) {
        if (name === "POST /leave" || name === "POST /archive") continue;
        for (const who of [owner, { key: keys.other }]) {
          const { headers, text } = await call(inside, who, "other", name, other, item);
          if (headers.get("cache-control") !== "no-store") wrong.push(`${name} may be kept`);
          if (/770000000\d\d/.test(readable(text + JSON.stringify([...headers]))))
            wrong.push(`${name}: ${text}`);
        }
      }
      const first = await call(inside, owner, "other", "GET /activity", other, { query: () => "limit=1" });
      const { nextCursor } = JSON.parse(first.text) as { nextCursor: string };
      expect(readable(nextCursor)).toContain('"id":');
    });
    expect(wrong).toEqual([]);
  });

  it("tell members that the workspace is archived, and nobody else", async () => {
    const wrong: string[] = [];
    await takenBack(async (app, db) => {
      await setWorkspaceArchived(db, ids.other, true, { actorId: ids.robin });
      // Leaving goes last, since after it Sky is an outsider too.
      const cases = Object.entries(CASES).sort(
        ([a], [b]) => Number(a === "POST /leave") - Number(b === "POST /leave"),
      );
      for (const [name, item] of cases) {
        const answer = await call(app, { cookie: cookies.sky }, "other", name, other);
        const says = /"code":"workspace_archived","message":"This workspace is archived"/.test(answer.text);
        if (says === Boolean(item.inArchived)) wrong.push(`${name}: ${answer.status} ${answer.text}`);
        if (item.inArchived) continue;
        const key = await call(app, { key: keys.other }, "_self", name, other);
        if (key.status !== 401) wrong.push(`${name} with a key: ${key.status}`);
        const outside = await call(app, { cookie: cookies.alex }, "other", name, other);
        const nowhere = await call(app, { cookie: cookies.alex }, "nowhere", name, other);
        if (outside.status !== 404 || outside.text !== nowhere.text)
          wrong.push(`${name} outside: ${outside.text}`);
      }
      const shown = await call(app, { cookie: cookies.sky }, "other", "GET ", other);
      const forOwner = await call(app, { cookie: cookies.robin }, "other", "GET ", other);
      expect(JSON.parse(forOwner.text)).toMatchObject({
        name: "Other",
        archivedAt: expect.any(String),
        owner: { id: ids.robin, username: "robin" },
      });
      expect(shown.status).toBe(404);
      expect((await call(app, { cookie: cookies.robin }, "other", "POST /unarchive", other)).status).toBe(
        200,
      );
      expect((await call(app, { key: keys.other }, "_self", "GET /boards", other)).status).toBe(200);
    });
    expect(wrong).toEqual([]);
  });
});

describe("addresses outside workspaces", () => {
  const send = async (target: App, who: Who, name: string, path = "", body?: unknown) => {
    const [method = "GET", route = ""] = name.split(" ");
    const init = sessionInit(
      who && "cookie" in who ? who.cookie : "",
      method,
      method === "GET" ? undefined : body,
    );
    const headers = init.headers as Record<string, string>;
    if (who && "key" in who) {
      delete headers.Cookie;
      headers.Authorization = `Bearer ${who.key}`;
    }
    const res = await target.request(`/api/v1${route.replace(":id", path)}`, { ...init, headers });
    return { status: res.status, text: await res.text() };
  };

  it("for running the server refuse everybody else before they learn anything", async () => {
    const wrong: string[] = [];
    for (const [name, make] of Object.entries(SERVER)) {
      const real = make({ user: ids.sky, workspace: ids.other, link: ids.link });
      const fake = make({ user: randomUUID(), workspace: randomUUID(), link: randomUUID() });
      for (const who of [{ cookie: cookies.robin }, { cookie: cookies.kim }, { key: keys.main }]) {
        const answers = [await send(app, who, name, ...real), await send(app, who, name, ...fake)];
        if (answers.some((answer) => answer.status !== 403) || answers[0]?.text !== answers[1]?.text) {
          wrong.push(`${name}: ${JSON.stringify(answers)}`);
        }
      }
      if ((await send(app, null, name, ...real)).status !== 401) wrong.push(`${name} without signing in`);
      await takenBack(async (app, db) => {
        // Naming another owner is only for when the present one is turned off.
        if (name.includes("/owner")) {
          await db.execute(`update users set disabled_at = now() where id = '${ids.robin}'`);
        }
        const answer = await send(app, { cookie: cookies.alex }, name, ...real);
        if (answer.status >= 300)
          wrong.push(`${name} for the server's owner: ${answer.status} ${answer.text}`);
      });
    }
    expect(wrong).toEqual([]);
  });

  it("for one's own account need no workspace", async () => {
    const wrong: string[] = [];
    const lone = await addAccount(db, "lone", PASSWORD);
    const cookie = (
      (
        await app.request(
          "/api/v1/auth/login",
          sessionInit("", "POST", { username: "lone", password: PASSWORD }),
        )
      ).headers.get("set-cookie") ?? ""
    ).split(";")[0] as string;
    await db.execute(`delete from workspace_members where user_id = '${lone.id}'`);
    for (const [name, open] of Object.entries(ACCOUNT)) {
      if (open === "anybody") continue;
      await takenBack(async (app) => {
        const nobody = await send(app, null, name, "", {});
        if (nobody.status !== 401) wrong.push(`${name} without signing in: ${nobody.status}`);
        const key = await send(app, { key: keys.main }, name, "", {});
        if ((key.status === 403) !== (open === "session")) wrong.push(`${name} with a key: ${key.status}`);
        const person = await send(
          app,
          { cookie },
          name,
          "",
          name.startsWith("PATCH") ? { timeFormat: "24h" } : {},
        );
        if (person.status === 404 || person.status >= 500) wrong.push(`${name} alone: ${person.status}`);
      });
    }
    const me = await send(app, { cookie }, "GET /auth/me");
    expect(JSON.parse(me.text)).toMatchObject({ user: { username: "lone" }, workspaces: [] });
    expect(JSON.parse((await send(app, { cookie }, "GET /settings")).text)).toEqual({
      timezone: "UTC",
      timeFormat: "auto",
    });
    expect(JSON.parse((await send(app, { cookie }, "GET /workspaces")).text)).toEqual([]);
    expect(wrong).toEqual([]);
  });

  it("name a key's own workspace and no other", async () => {
    const me = JSON.parse((await send(app, { key: keys.other }, "GET /auth/me")).text);
    expect(me).toMatchObject({ user: null, token: { name: "agent" }, workspaces: [{ slug: "other" }] });
    expect(me.workspaces).toHaveLength(1);
  });
});
