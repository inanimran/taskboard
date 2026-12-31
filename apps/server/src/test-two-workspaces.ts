import { randomUUID } from "node:crypto";
import type { Db } from "@taskboard/core";
import { createTestFiles } from "@taskboard/core/testing";
import { createInvite, createResetLink, createWorkspace } from "@taskboard/platform";
import { expect } from "vitest";
import { createApp } from "./app";
import { EventHub } from "./events";
import { addAccount, json, sessionInit, setupApp, workspaceIdOf } from "./test-util";

/** For tests: two workspaces with different people and the same names, keys and numbers in both. */

const PASSWORD = "correct horse";
type App = Awaited<ReturnType<typeof createApp>>;

/** Ids of things in one workspace, or for `missing` ids that exist nowhere. */
export type Refs = Record<
  | "board"
  | "board2"
  | "stage"
  | "stage2"
  | "stage3"
  | "label"
  | "property"
  | "task"
  | "task2"
  | "child"
  | "child2"
  | "comment"
  | "ownComment"
  | "question"
  | "gone"
  | "goneComment"
  | "goneStage"
  | "goneBoard"
  | "archivedBoard"
  | "batch"
  | "file"
  | "attachment"
  | "goneAttachment"
  | "member"
  | "invite"
  | "token",
  string
>;

export const missing = new Proxy({} as Refs, { get: () => randomUUID() });

/** The things a request names, in the order it names them. */
export function namedIn(request: (r: Refs) => unknown): (keyof Refs)[] {
  const named: (keyof Refs)[] = [];
  request(
    new Proxy({} as Refs, {
      get: (_, key: keyof Refs) => {
        named.push(key);
        return key;
      },
    }),
  );
  return named;
}

/**
 * All things from `refs`, except the one a request names at `place`, which is from `from`. For one
 * request only. With several wrong things at once, the first one refused would hide the others.
 */
export function withOneFrom(refs: Refs, from: Refs, place: number): Refs {
  let asked = 0;
  return new Proxy(refs, { get: (_, key: keyof Refs) => (asked++ === place ? from[key] : refs[key]) });
}

async function fill(
  { app, db }: { app: App; db: Db },
  slug: "main" | "other",
  ownerId: string,
  owner: string,
  member: { id: string; cookie: string },
) {
  const at = `/api/v1/workspaces/${slug}`;
  const send = async <T = { id: string }>(
    cookie: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> => {
    const res = await app.request(`${at}${path}`, sessionInit(cookie, method, body));
    expect(res.status, `${method} ${path}`).toBeLessThan(300);
    return res.status === 204 ? (undefined as T) : await json<T>(res);
  };
  const post = <T = { id: string }>(path: string, body?: unknown) => send<T>(owner, "POST", path, body);
  const board = await post<{ id: string; stages: { id: string }[] }>("/boards", {
    name: `Web ${slug}`,
    key: "WEB",
  });
  const [stage, stage2, stage3] = board.stages.map((item) => item.id);
  const board2 = await post("/boards", { name: "Second", key: "SEC" });
  const archivedBoard = await post("/boards", { name: "Old", key: "OLD" });
  await post(`/boards/${archivedBoard.id}/archive`);
  const goneBoard = await post("/boards", { name: "Gone", key: "GON" });
  await send(owner, "DELETE", `/boards/${goneBoard.id}`);
  const goneStage = await post(`/boards/${board.id}/stages`, { name: "Gone" });
  await send(owner, "DELETE", `/stages/${goneStage.id}`, {});
  const label = await post(`/boards/${board.id}/labels`, { name: "Bug" });
  const property = await post(`/boards/${board.id}/properties`, { name: "Size", type: "text" });
  const task = await post("/tasks", {
    title: `Secret of ${slug}`,
    boardId: board.id,
    stageId: stage,
    labelIds: [label.id],
    dueAt: "2026-12-30",
  });
  const task2 = await post("/tasks", { title: "Second", boardId: board.id, stageId: stage });
  // Below the first task too, given to the member and waiting for the second one.
  const child2 = await post("/tasks", {
    title: "Other child",
    parentTaskId: task.id,
    assigneeId: member.id,
    dependsOn: [task2.id],
    dueAt: "2026-12-30",
  });
  // Below the first task, given to the owner by the member, with a reminder that has fired.
  const child = await send(member.cookie, "POST", "/tasks", {
    title: "Child",
    parentTaskId: task.id,
    assigneeId: ownerId,
    dueAt: "2026-12-30",
  });
  await db.execute(`update tasks set remind_offset = 0, reminded_at = now() where id = '${child.id}'`);
  const gone = await post("/tasks", { title: `Gone of ${slug}`, boardId: board.id });
  await send(owner, "DELETE", `/tasks/${gone.id}`);
  const bulk = await post<{ batchId: string }>("/tasks/bulk", { ids: [task.id], priority: "high" });
  const token = await post<{ token: string; record: { id: string } }>("/tokens", { name: "agent" });
  const comment = async (body: string, more = {}) => {
    const res = await app.request(`${at}/tasks/${task.id}/comments`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ body, ...more }),
    });
    expect(res.status).toBe(201);
    return (await json<{ id: string }>(res)).id;
  };
  const commentId = await comment(`Words of ${slug}`);
  const question = await comment("Which one?", { needsAnswer: true });
  const goneComment = await comment("Gone");
  await send(owner, "DELETE", `/comments/${goneComment}`);
  const ownComment = await post(`/tasks/${task.id}/comments`, { body: "Mine" });
  const upload = async (path: string, name: string) => {
    const res = await app.request(`${at}/tasks/${path}/files`, {
      ...sessionInit(owner, "POST"),
      headers: { Cookie: owner, "X-Taskboard": "1", "X-Filename": name },
      body: `Contents of ${slug}`,
    });
    expect(res.status).toBe(201);
    return await json<{ file: { id: string }; attachment: { id: string } }>(res);
  };
  const { file, attachment } = await upload(task.id, "plan.txt");
  const { attachment: goneAttachment } = await upload(task.id, "gone.txt");
  await send(owner, "DELETE", `/attachments/${goneAttachment.id}`);
  const invite = await post<{ link: { id: string } }>("/invites", { role: "member" });
  const refs: Refs = {
    board: board.id,
    board2: board2.id,
    stage: String(stage),
    stage2: String(stage2),
    stage3: String(stage3),
    label: label.id,
    property: property.id,
    task: task.id,
    task2: task2.id,
    child: child.id,
    child2: child2.id,
    comment: commentId,
    ownComment: ownComment.id,
    question,
    gone: gone.id,
    goneComment,
    goneStage: goneStage.id,
    goneBoard: goneBoard.id,
    archivedBoard: archivedBoard.id,
    batch: bulk.batchId,
    file: file.id,
    attachment: attachment.id,
    goneAttachment: goneAttachment.id,
    member: member.id,
    invite: invite.link.id,
    token: token.record.id,
  };
  return { refs, key: token.token };
}

/** The tables with rows of workspaces. They are the same for every call, and looking them up is slow. */
let tables: string[] = [];

/** Every row of a workspace, to see that nothing in it changed. */
export async function contents(of: Db, workspaceId: string): Promise<string> {
  if (!tables.length) {
    const { rows } = await of.execute<{ name: string }>(
      "select table_name as name from information_schema.columns where column_name = 'workspace_id' and table_schema = 'public' order by 1",
    );
    expect(rows.length).toBeGreaterThan(15);
    tables = rows.map(({ name }) => name);
  }
  const each = tables.map(
    (name) =>
      `select '${name}' as name, coalesce(jsonb_agg(to_jsonb(t) - 'last_used_at' order by to_jsonb(t)::text), '[]') as rows from "${name}" t where workspace_id = '${workspaceId}'`,
  );
  return JSON.stringify((await of.execute(each.join(" union all "))).rows);
}

/**
 * Alex owns "main" and the server, Kim is a member there; Robin owns "other", Sky is a member. Nobody
 * is in both.
 */
export async function twoWorkspaces() {
  const { store: files } = createTestFiles();
  const setup = await setupApp({ files });
  const { db, app } = setup;
  const kim = await addAccount(db, "kim", PASSWORD);
  const [robin, sky] = [await addAccount(db, "robin", PASSWORD), await addAccount(db, "sky", PASSWORD)];
  const { id: otherId } = await createWorkspace(
    db,
    { name: "Other", slug: "other", ownerId: robin.id },
    { actorId: setup.user.id },
  );
  const signIn = async (name: string) => (await setup.login(name, PASSWORD)).cookie;
  const cookies = {
    alex: await signIn("alex"),
    kim: await signIn("kim"),
    robin: await signIn("robin"),
    sky: await signIn("sky"),
  };
  const mainId = await workspaceIdOf(db);
  for (const cookie of [cookies.robin, cookies.sky]) {
    const left = await app.request("/api/v1/workspaces/main/leave", sessionInit(cookie, "POST"));
    expect(left.status).toBe(204);
  }
  const { token } = await createInvite(db, { workspaceId: otherId, role: "member" }, new Date(), {
    actorId: robin.id,
  });
  const joined = await app.request(
    "/api/v1/auth/link/accept",
    sessionInit(cookies.sky, "POST", { token, join: true }),
  );
  expect(joined.status).toBe(200);
  const first = await fill(setup, "main", setup.user.id, cookies.alex, { id: kim.id, cookie: cookies.kim });
  const second = await fill(setup, "other", robin.id, cookies.robin, { id: sky.id, cookie: cookies.sky });
  const main = first.refs;
  const other = second.refs;
  const keys = { main: first.key, other: second.key };
  const reset = await createResetLink(db, sky.id, new Date(), { actorId: setup.user.id });
  const ids = { main: mainId, other: otherId, sky: sky.id, robin: robin.id, link: reset.record.id };

  /** A transaction as the database of a server; it only misses how many connections there are. */
  const asDb = (tx: object): Db =>
    Object.assign(tx, { $client: (db as Db & { $client: unknown }).$client }) as unknown as Db;

  /** Runs something against the server and takes back all it did. */
  async function takenBack(run: (app: App, db: Db) => Promise<void>): Promise<void> {
    const undo = new Error("undo");
    await db
      .transaction(async (tx) => {
        const inside = asDb(tx);
        await run(await createApp({ db: inside, events: new EventHub(), files }), inside);
        throw undo;
      })
      .catch((err) => {
        if (err !== undo) throw err;
      });
  }

  return {
    app,
    db,
    events: setup.events,
    files,
    login: setup.login,
    user: setup.user,
    cookies,
    keys,
    ids,
    main,
    other,
    asDb,
    takenBack,
  };
}
export type TwoWorkspaces = Awaited<ReturnType<typeof twoWorkspaces>>;
