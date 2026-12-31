import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { request as httpRequest, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createClient } from "@taskboard/client";
import { type Db, FileStore, type FileStoreOptions, Storages } from "@taskboard/core";
import { createTestFiles, MemoryStorage, storageFull } from "@taskboard/core/testing";
import { removeWorkspaceMember, revokeAnyApiToken, updateUserAdmin } from "@taskboard/platform";
import sharp from "sharp";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { createApp } from "./app";
import { streamBody } from "./body";
import { EventHub } from "./events";
import { openFiles } from "./files";
import { configureLogging } from "./log";
import { loadPreviews, type MakePreview } from "./previews";
import { startReminderLoop } from "./reminders";
import { type TwoWorkspaces, twoWorkspaces } from "./test-two-workspaces";
import { sessionInit } from "./test-util";

/** Files over a real connection, in a real folder. */

let world: TwoWorkspaces;
let makePreview: MakePreview;
beforeAll(async () => {
  [world, makePreview] = await Promise.all([twoWorkspaces(), loadPreviews()]);
}, 30_000);

const MAIN = "/api/v1/workspaces/main";
/** For what has to happen soon, also on a machine that is busy with other things. */
const PATIENCE_MS = 15_000;
vi.setConfig({ testTimeout: 2 * PATIENCE_MS });

async function start(
  options: Partial<Omit<FileStoreOptions, "storages">> & { corsOrigin?: string; storages?: Storages } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "taskboard-files-"));
  const { corsOrigin, storages: given, ...rest } = options;
  const storages = given ?? new Storages({ storage: "local", local: { dir }, s3: null });
  await storages.active?.check();
  const files = new FileStore({ storages, maxFileBytes: null, workspaceBytes: null, makePreview, ...rest });
  const events = new EventHub();
  const app = await createApp({ db: world.db, events, files, ...(corsOrigin ? { corsOrigin } : {}) });
  let server: ReturnType<typeof serve> | undefined;
  let hangUp = () => {};
  /** Resolves when a sender has gone, after the server has heard of it. */
  const hungUp = new Promise<void>((resolve) => {
    hangUp = resolve;
  });
  const port = await new Promise<number>((ready) => {
    server = serve(
      { fetch: app.fetch, port: 0, hostname: "127.0.0.1", serverOptions: { requestTimeout: 0 } },
      (info: AddressInfo) => ready(info.port),
    );
    server.on("request", (_req: unknown, res: ServerResponse) => {
      res.once("close", () => {
        if (!res.writableFinished) hangUp();
      });
    });
  });
  onTestFinished(() => {
    if (server && "closeAllConnections" in server) server.closeAllConnections();
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const stored = () =>
    readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name);
  return { app, events, files, dir, stored, hungUp, port, url: `http://127.0.0.1:${port}` };
}
type Started = Awaited<ReturnType<typeof start>>;

type Uploaded = {
  file: { id: string; name: string; hasPreview: boolean };
  attachment: { id: string } | null;
};
const upload = async (
  { url }: Pick<Started, "url">,
  body: Uint8Array<ArrayBuffer> | string,
  {
    name = "a.txt",
    cookie = world.cookies.alex,
    at = MAIN,
    task = world.main.task,
    query = "",
    headers = {},
  } = {},
) =>
  await fetch(`${url}${at}/tasks/${task}/files${query}`, {
    method: "POST",
    headers: { Cookie: cookie, "X-Taskboard": "1", "X-Filename": encodeURIComponent(name), ...headers },
    body,
  });
const uploaded = async (...args: Parameters<typeof upload>): Promise<Uploaded> => {
  const res = await upload(...args);
  expect(res.status).toBe(201);
  return (await res.json()) as Uploaded;
};
const get = async ({ url }: Started, path: string, headers: Record<string, string> = {}, method = "GET") =>
  await fetch(`${url}/api/v1/files/${path}`, { method, headers: { Cookie: world.cookies.alex, ...headers } });
const codeOf = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

/** Sends the first part of an upload until it is stored; the returned functions send the rest, or give up. */
async function hold(
  { port, stored }: Started,
  path: string,
  headers: Record<string, string>,
  size = 6,
  start = "abc",
) {
  const req = httpRequest({
    port,
    method: "POST",
    path,
    agent: false,
    headers: { "Content-Length": size, "X-Filename": "held.txt", ...headers },
  });
  const answer = new Promise<{ status: number; text: string }>((resolve, reject) => {
    req.on("error", reject);
    req.on("response", (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        text += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
  });
  answer.catch(() => {});
  req.write(start);
  await expect.poll(() => stored().length, { timeout: PATIENCE_MS }).toBe(1);
  return { answer, finish: (rest = "def") => req.end(rest), giveUp: () => req.destroy() };
}

describe("a file that is asked for", () => {
  it("shows a picture and its preview, and nothing else, inside a page", async () => {
    const server = await start();
    const picture = await sharp({ create: { width: 1500, height: 900, channels: 3, background: "#48a" } })
      .png()
      .toBuffer();
    const { file } = await uploaded(server, new Uint8Array(picture), { name: 'Büro "1".png' });
    expect(file).toMatchObject({ name: 'Büro "1".png', hasPreview: true, width: 1500, height: 900 });
    const full = await get(server, file.id);
    expect(Buffer.from(await full.arrayBuffer()).equals(picture)).toBe(true);
    expect(Object.fromEntries(full.headers)).toMatchObject({
      "content-type": "image/png",
      "content-length": String(picture.length),
      "content-disposition": `inline; filename="B_ro _1_.png"; filename*=UTF-8''B%C3%BCro%20%221%22.png`,
      "cache-control": "private, no-cache",
      "x-content-type-options": "nosniff",
      "content-security-policy":
        "default-src 'none'; sandbox; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "cross-origin-resource-policy": "same-origin",
      "referrer-policy": "no-referrer",
    });
    const small = await get(server, `${file.id}?preview=true`);
    expect(small.headers.get("content-type")).toBe("image/webp");
    expect((await sharp(await small.arrayBuffer()).metadata()).width).toBe(1200);
    const saved = await get(server, `${file.id}?download=true`);
    expect(saved.headers.get("content-disposition")).toMatch(/^attachment; /);

    // Known already, so nothing is read from the storage; still, whoever asks must be allowed to.
    const etag = full.headers.get("etag") ?? "";
    expect(small.headers.get("etag")).not.toBe(etag);
    for (const known of [etag, `W/${etag}`, `"x", ${etag}`]) {
      const again = await get(server, file.id, { "If-None-Match": known });
      expect(again.status).toBe(304);
      expect(again.headers.get("cache-control")).toBe("private, no-cache");
    }
    const stranger = await get(server, file.id, { "If-None-Match": etag, Cookie: world.cookies.robin });
    expect(stranger.status).toBe(404);
    expect(stranger.headers.get("cache-control")).toBe("no-store");
    const head = await get(server, file.id, {}, "HEAD");
    expect([head.status, head.headers.get("content-length")]).toEqual([200, String(picture.length)]);
  });

  it.each([
    ["<html><script>alert(1)</script>", "text/html; charset=utf-8"],
    ['<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>', "image/svg+xml"],
    ["%PDF-1.7", "application/pdf"],
    ["Hello", "text/plain; charset=utf-8"],
    ["", "application/octet-stream"],
  ])("only saves %j, whatever it is called", async (text, type) => {
    const server = await start();
    const { file } = await uploaded(server, text, {
      name: "picture.png",
      headers: { "Content-Type": "image/png" },
    });
    expect(file.hasPreview).toBe(false);
    const res = await get(server, file.id);
    expect(res.headers.get("content-type")).toBe(type);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; /);
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(await res.text()).toBe(text);
    expect((await get(server, `${file.id}?preview=true`)).status).toBe(404);
  });

  it("is found under its id in any case, like the link in a text that names it", async () => {
    const server = await start();
    const { file } = await uploaded(server, "Hello");
    const shouted = file.id.toUpperCase();
    expect(await (await get(server, shouted)).text()).toBe("Hello");
    const saved = await fetch(`${server.url}${MAIN}/tasks/${world.main.task2}`, {
      ...sessionInit(world.cookies.alex, "PATCH", { notes: `/api/v1/files/${shouted}` }),
    });
    expect((await saved.json()) as object).toMatchObject({ files: [{ id: file.id }] });
  });

  it("leaves the browser's cache with the session", async () => {
    const { login, app } = world;
    const cleared = (res: Response) => res.headers.get("clear-site-data");
    const first = await login();
    expect(cleared(first.res)).toBeNull();
    const again = await login(undefined, undefined, { Cookie: first.cookie });
    expect(cleared(again.res)).toBe('"cache"');
    const out = await app.request("/api/v1/auth/logout", sessionInit(again.cookie, "POST"));
    expect([out.status, cleared(out)]).toEqual([204, '"cache"']);
    const { cookie } = await login("kim", "correct horse");
    const passwords = { current: "correct horse", next: "correct horse" };
    const changed = await app.request("/api/v1/auth/password", sessionInit(cookie, "POST", passwords));
    expect([changed.status, cleared(changed)]).toEqual([200, '"cache"']);
    world.cookies.kim = (changed.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  });

  it("does not say whether a file of somebody else exists", async () => {
    const server = await start();
    const { file } = await uploaded(server, "secret");
    const nowhere = "00000000-0000-4000-8000-000000000000";
    const bearer = (key: string) => ({ Cookie: "", Authorization: `Bearer ${key}` });
    for (const headers of [{ Cookie: world.cookies.robin }, bearer(world.keys.other)]) {
      const answers = await Promise.all(
        [file.id, nowhere, "nonsense", `${file.id}?preview=true`, `${file.id}?info=true`].map(
          async (path) => {
            const res = await get(server, path, headers);
            return `${res.status} ${await res.text()}`;
          },
        ),
      );
      expect(new Set(answers).size).toBe(1);
      expect(answers[0]).toContain("404");
    }
    for (const path of [file.id, `${file.id}?info=true`]) {
      expect((await get(server, path, { Cookie: "" })).status).toBe(401);
    }
    for (const headers of [{ Cookie: world.cookies.kim }, bearer(world.keys.main)]) {
      expect(await (await get(server, file.id, headers)).text()).toBe("secret");
      expect(await (await get(server, `${file.id}?info=true`, headers)).json()).toMatchObject(file);
    }
  });

  it("says so when the storage lost it, and lets another origin show it only when that is set up", async () => {
    const storage = new MemoryStorage();
    const server = await start({
      storages: new Storages({ storage: "local", local: null, s3: null }, [storage]),
      corsOrigin: "https://app.example",
    });
    const { file } = await uploaded(server, "Hello");
    const res = await get(server, file.id, { Origin: "https://app.example" });
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-site");
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.example");
    storage.files.clear();
    const lost = await get(server, file.id);
    expect([lost.status, await codeOf(lost)]).toEqual([503, "unavailable"]);
  });
});

describe("an upload", () => {
  it("goes through the client, for a file and for a text", async () => {
    const server = await start();
    const client = createClient({ baseUrl: server.url, token: world.keys.main });
    const me = await client.auth.me();
    expect(me.files).toEqual({ enabled: true, maxBytes: null, canOpen: true });
    const files = client.workspace("_self").files;
    const text = new Blob(["Hello"]);
    const one = await files.upload(world.main.task, text, { name: "Grüße 😀.txt", idempotencyKey: "one" });
    expect(one.file.name).toBe("Grüße 😀.txt");
    expect(
      await files.upload(world.main.task, text, { name: "Grüße 😀.txt", idempotencyKey: "one" }),
    ).toEqual(one);
    expect(await files.info(one.file.id)).toEqual({ ...one.file, workspaceId: world.ids.main });
    const two = await files.upload(world.main.task2, text, { attach: false });
    expect(two.attachment).toBeNull();
    const attachment = await files.attach(world.main.task2, two.file.id);
    await files.removeAttachment(attachment.id);
    expect(await files.restoreAttachment(attachment.id)).toEqual({ restored: { attachment: 1 } });
    const cancel = new AbortController();
    cancel.abort();
    await expect(files.upload(world.main.task, text, { signal: cancel.signal })).rejects.toMatchObject({
      code: "cancelled",
    });
    expect(server.stored()).toHaveLength(2);
  });

  it("sends the same key again without another file, also when it is large", async () => {
    const server = await start();
    const large = new Uint8Array(100 * 1024 * 1024);
    const headers = { "Idempotency-Key": "large" };
    const first = await uploaded(server, large, { headers });
    expect(await uploaded(server, large, { headers })).toEqual(first);
    expect(server.stored()).toEqual([first.file.id]);
  });

  it("is refused in plain words", async () => {
    const server = await start({ maxFileBytes: 5, workspaceBytes: 8 });
    const cases: [Response, number, string][] = [
      [await upload(server, "too long"), 413, "too_large"],
      [await upload(server, "abc", { task: "missing" }), 404, "not_found"],
      [await upload(server, "abc", { headers: { "X-Filename": "%" } }), 400, "invalid"],
      [
        await upload(server, "abc", { headers: { "Content-Type": "multipart/form-data; boundary=x" } }),
        415,
        "unsupported_media_type",
      ],
      [await upload(server, "abc", { cookie: world.cookies.robin }), 404, "not_found"],
      [await upload(server, "abc", { headers: { "X-Taskboard": "" } }), 403, "csrf_failed"],
      [await upload(server, "abc", { cookie: "" }), 401, "unauthorized"],
    ];
    for (const [res, status, code] of cases) expect([res.status, await codeOf(res)]).toEqual([status, code]);
    await world.db.execute("delete from file_refs");
    await world.db.execute("delete from files");
    await uploaded(server, "12345");
    const full = await upload(server, "6789");
    expect([full.status, await codeOf(full)]).toEqual([413, "too_large"]);
    expect(server.stored()).toHaveLength(1);

    const off = await start({ storages: new Storages({ storage: null, local: null, s3: null }) });
    const refused = await upload(off, "abc");
    expect([refused.status, await codeOf(refused)]).toEqual([409, "files_off"]);
    const me = await fetch(`${off.url}/api/v1/auth/me`, { headers: { Cookie: world.cookies.alex } });
    expect(await me.json()).toMatchObject({ files: { enabled: false, maxBytes: null, canOpen: false } });
  });

  it("says that the disk is full, and ends the connection the rest would come over", async () => {
    const storage = new MemoryStorage();
    const server = await start({
      storages: new Storages({ storage: "local", local: null, s3: null }, [storage]),
    });
    storage.failNext = { on: "put", error: storageFull() };
    const res = await upload(server, "abc");
    expect([res.status, res.headers.get("connection")]).toEqual([507, "close"]);
    expect(await codeOf(res)).toBe("storage_full");
  });

  it("gets its answer through to somebody who is still sending", async () => {
    const storage = new MemoryStorage();
    const storages = new Storages({ storage: "local", local: null, s3: null }, [storage]);
    const [small, broken] = [await start({ maxFileBytes: 5 }), await start({ storages })];
    // Fails with most of the file still to come.
    storage.put = async ({ body }) => {
      for await (const _ of body) throw storageFull();
      throw new Error("empty");
    };
    const large = new Uint8Array(50_000_000);
    const send = async ({ port }: Started, headers = {}) =>
      await new Promise<number>((resolve, reject) => {
        const req = httpRequest({
          ...{ port, method: "POST", path: `${MAIN}/tasks/${world.main.task}/files`, agent: false },
          headers: { Cookie: world.cookies.alex, "X-Taskboard": "1", "X-Filename": "a", ...headers },
        });
        req.on("error", reject);
        req.on("response", (res) => res.on("data", () => {}).on("end", () => resolve(res.statusCode ?? 0)));
        req.end(large);
      });
    const known = { "Content-Length": large.byteLength };
    for (let i = 0; i < 10; i++) {
      expect([await send(small, known), await send(small), await send(broken, known)]).toEqual([
        413, 413, 507,
      ]);
    }
  });

  it("leaves nothing behind when the sender goes away", async () => {
    const server = await start();
    const lines: string[] = [];
    configureLogging({ level: "info", format: "json", write: (line) => lines.push(line) });
    onTestFinished(() => configureLogging({ level: "error", format: "text", write: () => {} }));
    const headers = { Cookie: world.cookies.alex, "X-Taskboard": "1" };
    const held = await hold(server, `${MAIN}/tasks/${world.main.task}/files`, headers);
    held.giveUp();
    // That somebody cancels is nothing for whoever runs the server to look into. By then all is removed.
    await expect.poll(() => lines.join(), { timeout: PATIENCE_MS }).toContain('"status":400');
    expect(lines.join()).not.toContain('"level":"error"');
    expect(server.stored()).toEqual([]);
    const left = await world.db.execute("select 1 from files where name = 'held.txt'");
    expect(left.rows).toEqual([]);
  });

  it("is no failure of the server when the sender goes away while it makes the preview", async () => {
    const lines: string[] = [];
    configureLogging({ level: "info", format: "json", write: (line) => lines.push(line) });
    onTestFinished(() => configureLogging({ level: "error", format: "text", write: () => {} }));
    let leave = () => {};
    const server: Started = await start({
      makePreview: async () => {
        leave();
        await server.hungUp;
        return null;
      },
    });
    const headers = { Cookie: world.cookies.alex, "X-Taskboard": "1" };
    const held = await hold(server, `${MAIN}/tasks/${world.main.task}/files`, headers, 6, "GIF");
    leave = held.giveUp;
    held.finish("89a");
    await expect.poll(() => lines.join(), { timeout: PATIENCE_MS }).toContain('"status":400');
    expect(lines.join()).not.toContain('"level":"error"');
    expect(server.stored()).toEqual([]);
  });

  type Change = (db: Db, key: { id: string }) => Promise<unknown>;
  it.each<[string, "session" | "key", number, () => Change]>([
    [
      "signing out",
      "session",
      401,
      () => async () => await world.app.request("/api/v1/auth/logout", sessionInit(cookieOfSky, "POST")),
    ],
    [
      "stopping the key",
      "key",
      401,
      () =>
        (db, { id }) =>
          revokeAnyApiToken(db, { actorId: world.ids.robin, workspaceId: world.ids.other, id }, new Date()),
    ],
    [
      "turning the account off",
      "session",
      401,
      () => (db) => updateUserAdmin(db, world.ids.sky, { disabled: true }, { actorId: world.user.id }),
    ],
    [
      "a removal",
      "session",
      404,
      () => (db) =>
        removeWorkspaceMember(
          db,
          { workspaceId: world.ids.other, userId: world.ids.sky },
          { actorId: world.ids.robin },
        ),
    ],
  ])("makes no file after %s", async (what, by, status, change) => {
    const server = await start();
    await updateUserAdmin(world.db, world.ids.sky, { disabled: false }, { actorId: world.user.id });
    cookieOfSky = (await world.login("sky", "correct horse")).cookie;
    const made = await world.app.request(
      "/api/v1/workspaces/other/tokens",
      sessionInit(cookieOfSky, "POST", { name: `before ${what}` }),
    );
    const { token, record } = (await made.json()) as { token: string; record: { id: string } };
    const headers: Record<string, string> =
      by === "key" ? { Authorization: `Bearer ${token}` } : { Cookie: cookieOfSky, "X-Taskboard": "1" };
    const path = `/api/v1/workspaces/other/tasks/${world.other.task}/files`;
    const held = await hold(server, path, headers);
    await change()(world.db, record);
    held.finish();
    const answer = await held.answer;
    expect(answer.status).toBe(status);
    expect(server.stored()).toEqual([]);
    expect((await world.db.execute("select 1 from files where name = 'held.txt'")).rows).toEqual([]);
  });
  let cookieOfSky = "";

  it("may take long as long as something arrives, and ends when nothing does", async () => {
    let waited = 0;
    const slow = new ReadableStream<Uint8Array>({
      async pull(controller) {
        waited += 1;
        await new Promise((resolve) => setTimeout(resolve, waited === 4 ? 1_000 : 60));
        controller.enqueue(new Uint8Array([waited]));
      },
    });
    const req = new Request("http://x", { method: "POST", body: slow, duplex: "half" } as RequestInit);
    const got: number[] = [];
    const reading = (async () => {
      for await (const part of streamBody(req, 100)) got.push(part.byteLength);
    })();
    await expect(reading).rejects.toMatchObject({ status: 408 });
    expect(got).toHaveLength(3);
  });

  it("does not count the time the storage takes as silence", async () => {
    const body = new Blob([randomBytes(200_000)]);
    const req = new Request("http://x", { method: "POST", body });
    let size = 0;
    for await (const part of streamBody(req, 50)) {
      size += part.byteLength;
      await new Promise((resolve) => setTimeout(resolve, 80));
    }
    expect(size).toBe(200_000);
  });
});

it("removes unused files on a timer", async () => {
  const { store, storage, upload: put } = createTestFiles();
  const { createCtx, listAllWorkspaces } = await import("@taskboard/core");
  const [workspace] = await listAllWorkspaces(world.db);
  if (!workspace) throw new Error("missing");
  const ctx = createCtx({
    db: world.db,
    workspace,
    actor: "alex",
    userId: world.user.id,
    role: "owner",
    tz: "UTC",
    now: () => new Date(Date.now() - 31 * 86_400_000),
  });
  await put(ctx, world.main.task, { attach: false });
  const stop = startReminderLoop({
    db: world.db,
    now: () => new Date(),
    events: new EventHub(),
    files: store,
  });
  await expect.poll(() => storage.files.size).toBe(0);
  await stop();
});

it("does not start with a folder it cannot use, and starts without files", async () => {
  const none = { storage: null, local: null, s3: null, maxFileBytes: null, workspaceBytes: null };
  expect((await openFiles(none)).enabled).toBe(false);
  const dir = join(tmpdir(), `taskboard-missing-${process.pid}`);
  await expect(openFiles({ ...none, storage: "local", local: { dir } })).rejects.toThrow(
    /FILES_DIR: the folder .* does not exist. Create it, or mount a volume/,
  );
  // New files go elsewhere, so the old folder being gone is no reason to stay down.
  const s3 = {
    bucket: "b",
    region: "r",
    endpoint: "http://127.0.0.1:9",
    accessKeyId: "a",
    secretAccessKey: "s",
    forcePathStyle: true,
    prefix: "",
  };
  expect((await openFiles({ ...none, storage: "s3", local: { dir }, s3 })).enabled).toBe(true);
});
