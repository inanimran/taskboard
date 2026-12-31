import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type TwoWorkspaces, twoWorkspaces } from "./test-two-workspaces";
import { sessionInit } from "./test-util";

const CLI = resolve(dirname(fileURLToPath(import.meta.url)), "../../cli");

let world: TwoWorkspaces;
let server: ReturnType<typeof serve>;
let url: string;
let home: string;
const requests: string[] = [];

beforeAll(async () => {
  world = await twoWorkspaces();
  await new Promise<void>((ready) => {
    server = serve(
      {
        fetch: (request: Request) => {
          requests.push(`${request.method} ${new URL(request.url).pathname}`);
          return world.app.fetch(request);
        },
        hostname: "127.0.0.1",
        port: 0,
      },
      () => ready(),
    );
  });
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  home = mkdtempSync(join(tmpdir(), "taskboard-cli-"));
}, 30_000);
afterAll(() => {
  server.close();
  rmSync(home, { recursive: true, force: true });
});

const cliOf = () => [join(CLI, "node_modules/.bin/tsx"), join(CLI, "src/main.ts")];

/** The command as people run it, in its own process, with what it asked the server. */
async function taskboard(args: string[], opts: { input?: string; env?: Record<string, string> } = {}) {
  requests.length = 0;
  const child = spawn(join(CLI, "node_modules/.bin/tsx"), [join(CLI, "src/main.ts"), ...args], {
    env: { PATH: process.env.PATH, HOME: home, XDG_CONFIG_HOME: home, ...opts.env },
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  child.stderr.on("data", (chunk) => {
    err += chunk;
  });
  child.stdin.end(opts.input ?? "");
  const code = await new Promise((done) => child.on("close", done));
  return { code, out, err, asked: [...requests] };
}

it("keeps two workspaces apart, and switches between them", async () => {
  const { keys, ids } = world;
  // The keys come from standard input, so they are in no command line.
  const first = await taskboard(["login", "--url", url], { input: `${keys.main}\n` });
  expect([first.code, first.err]).toEqual([0, ""]);
  expect(first.out).toContain("Signed in to Workspace");
  expect((await taskboard(["login", "--url", url, "--token", "-"], { input: keys.other })).out).toContain(
    "Signed in to Other",
  );
  expect(JSON.parse(readFileSync(join(home, "taskboard/config.json"), "utf8"))).toEqual({
    default: "main",
    workspaces: {
      main: { url, token: keys.main, id: ids.main },
      other: { url, token: keys.other, id: ids.other },
    },
  });

  const [here, there, byEnv, before] = await Promise.all([
    taskboard(["show", "WEB-1"]),
    taskboard(["show", "WEB-1", "-w", "other"]),
    taskboard(["users"], { env: { TASKBOARD_WORKSPACE: "other" } }),
    taskboard(["--workspace=other", "users"]),
  ]);
  expect(here.out).toContain("Secret of main");
  expect(there.out).toContain("Secret of other");
  expect(byEnv.out).toMatch(/robin[\s\S]*sky/);
  expect(before.out).toBe(byEnv.out);
  expect(here.out + there.out).not.toMatch(/Secret of main[\s\S]*Secret of other[\s\S]*Secret of main/);

  expect((await taskboard(["workspaces", "use", "other"])).code).toBe(0);
  expect((await taskboard(["workspaces"])).out).toBe(`  main   ${url}\n* other  ${url}\n`);
  expect((await taskboard(["add", "From the terminal", "--board", "WEB"])).out).toMatch(/^WEB-\d+\n$/);
  expect((await taskboard(["ls", "--q", "terminal", "-w", "main"])).out).toContain("No tasks");
  expect((await taskboard(["ls", "--q", "terminal"])).out).toContain("From the terminal");
}, 40_000);

it("never replaces a saved workspace by another one unasked", async () => {
  const { app, cookies, keys, ids } = world;
  const env = { XDG_CONFIG_HOME: join(home, "replace") };
  const file = join(env.XDG_CONFIG_HOME, "taskboard/config.json");
  const saved = () => JSON.parse(readFileSync(file, "utf8")).workspaces;
  const login = (key: string, ...args: string[]) =>
    taskboard(["login", "--url", url, "--name", "work", ...args], { input: key, env });
  expect((await login(keys.main)).code).toBe(0);

  const refused = await login(keys.other);
  expect(refused.code).toBe(1);
  expect(refused.err).toContain("Nothing was changed");
  expect(refused.err).toMatch(/--name <name>.*--replace/);
  expect(refused.err + refused.out).not.toContain(keys.main);
  expect(saved()).toEqual({ work: { url, token: keys.main, id: ids.main } });

  // Another key for the same workspace is what login is for.
  const made = await app.request(
    "/api/v1/workspaces/main/tokens",
    sessionInit(cookies.alex, "POST", { name: "second" }),
  );
  const { token } = (await made.json()) as { token: string };
  expect((await login(token)).code).toBe(0);
  expect(saved().work.token).toBe(token);

  // The same workspace on what is written as another server.
  const elsewhere = url.replace("127.0.0.1", "localhost");
  writeFileSync(
    file,
    JSON.stringify({ default: "work", workspaces: { work: { url: elsewhere, token, id: ids.main } } }),
  );
  expect((await login(keys.main)).err).toContain(elsewhere);

  expect((await login(keys.other, "--replace")).code).toBe(0);
  expect(saved()).toEqual({ work: { url, token: keys.other, id: ids.other } });
}, 40_000);

it("needs one request with a key from the environment, and the server checks a workspace named with it", async () => {
  const { keys } = world;
  const env = { TASKBOARD_URL: url, TASKBOARD_TOKEN: keys.other, XDG_CONFIG_HOME: join(home, "none") };
  const listed = await taskboard(["boards", "--json"], { env });
  expect(listed.asked).toEqual(["GET /api/v1/workspaces/_self/boards"]);
  expect(JSON.parse(listed.out)).toEqual(
    expect.arrayContaining([expect.objectContaining({ name: "Web other" })]),
  );
  expect((await taskboard(["boards", "-w", "other"], { env })).code).toBe(0);
  const wrong = await taskboard(["boards", "-w", "main"], { env });
  expect([wrong.code, wrong.err]).toEqual([1, "error: Workspace not found\n"]);
  const refused = await taskboard(["boards"], { env: { ...env, TASKBOARD_TOKEN: "tb_nothing" } });
  expect([refused.code, refused.err]).toEqual([1, "error: Invalid or revoked API token\n"]);
}, 40_000);

it("attaches, lists, downloads and removes files, each key only in its own workspace", async () => {
  const { keys, main, other } = world;
  const dir = mkdtempSync(join(home, "files-"));
  const as = (key: string) => ({ env: { TASKBOARD_URL: url, TASKBOARD_TOKEN: key } });
  const bytes = randomBytes(3_000_000);
  writeFileSync(join(dir, "data.bin"), bytes);
  writeFileSync(join(dir, "note.txt"), "Hello");

  const sent = await taskboard(
    ["attach", "WEB-1", join(dir, "data.bin"), join(dir, "note.txt")],
    as(keys.other),
  );
  expect([sent.code, sent.err]).toEqual([0, ""]);
  expect(sent.out).toMatch(/^Attached data\.bin \(2\.9 MB\) {2}\S+\nAttached note\.txt \(5 B\) {2}\S+\n$/);
  const id = /data\.bin .*? {2}(\S+)/.exec(sent.out)?.[1] ?? "";
  const shown = await taskboard(["show", "WEB-1"], as(keys.other));
  // In the order they were typed, although the small one arrives first.
  expect(shown.out).toMatch(/Attachments:\n {2}plan\.txt .*\n {2}data\.bin \(2\.9 MB\).*\n {2}note\.txt/);

  const target = join(dir, "back.bin");
  expect((await taskboard(["files", "get", id, "-o", target], as(keys.other))).code).toBe(0);
  expect(readFileSync(target).equals(bytes)).toBe(true);
  const again = await taskboard(["files", "get", id, "-o", target], as(keys.other));
  expect([again.code, again.err]).toEqual([1, expect.stringContaining("is there already")]);

  const piped = await taskboard(["attach", "WEB-1", "-", "--name", "in.txt", "--inline"], {
    ...as(keys.other),
    input: "From a pipe",
  });
  const link = /^\[in\.txt\]\((\/api\/v1\/files\/\S+)\)\n$/.exec(piped.out)?.[1] ?? "";
  await taskboard(["comment", "WEB-1", `See ${link}`], as(keys.other));
  expect((await taskboard(["files", "get", link, "-o", "-"], as(keys.other))).out).toBe("From a pipe");
  // Whoever reads it may stop early.
  const headed = spawn("sh", ["-c", `"$0" "$1" files get ${id} -o - | head -c 10 | wc -c`, ...cliOf()], {
    env: { PATH: process.env.PATH, HOME: home, ...as(keys.other).env },
  });
  let said = "";
  headed.stdout.on("data", (chunk) => {
    said += chunk;
  });
  headed.stderr.on("data", (chunk) => {
    said += chunk;
  });
  await new Promise((done) => headed.on("close", done));
  expect(said.trim()).toBe("10");
  const none = await taskboard(["attach", "WEB-999", "-", "--name", "a"], as(keys.other));
  expect(none.err).toBe("error: Task not found\n");
  const listed = await taskboard(["files", "WEB-1"], as(keys.other));
  expect(listed.out).toMatch(/plan\.txt +\d+ B +attached/);
  expect(listed.out).toMatch(/in\.txt +11 B +comment/);

  // The key of the other workspace finds none of it, and changes nothing there.
  const { rows: before } = await world.db.execute("select id, deleted_at from file_refs order by id");
  const [got, removed, attached, wrongPlace, mine] = await Promise.all([
    taskboard(["files", "get", id, "-o", join(dir, "stolen")], as(keys.main)),
    taskboard(["files", "rm", other.attachment, "--yes"], as(keys.main)),
    taskboard(["attach", other.task, join(dir, "note.txt")], as(keys.main)),
    // It says that it is for "other" but has the key for "main", also when the file is there.
    taskboard(["-w", "other", "files", "get", main.file, "-o", join(dir, "stolen")], as(keys.main)),
    taskboard(["files", "WEB-1"], as(keys.main)),
  ]);
  expect([got.err, removed.err, attached.err, wrongPlace.err]).toEqual([
    "error: File not found\n",
    "error: Attachment not found\n",
    `error: ${join(dir, "note.txt")}: Task not found\n`,
    "error: Workspace not found\n",
  ]);
  expect([got.code, removed.code, attached.code, wrongPlace.code]).toEqual([1, 1, 1, 1]);
  expect(mine.out).not.toContain("data.bin");
  expect(readdirSync(dir).sort()).toEqual(["back.bin", "data.bin", "note.txt"]);
  const { rows: after } = await world.db.execute("select id, deleted_at from file_refs order by id");
  expect(after).toEqual(before);

  // What other people write cannot reach into the terminal, but scripts get it as it is.
  const nasty = "Bad \u001b]0;title\u0007\u202e\u009b2J\nnext line";
  await taskboard(["comment", "WEB-1", nasty], as(keys.other));
  await taskboard(["edit", "WEB-1", "--notes", nasty], as(keys.other));
  const read = [
    ["show", "WEB-1"],
    ["comments", "WEB-1"],
    ["prompt", "WEB-1"],
  ];
  for (const { out } of await Promise.all(read.map((args) => taskboard(args, as(keys.other))))) {
    expect(out).toMatch(/Bad .*title.*\n +next line|Bad .*title.*\nnext line/);
    for (const sign of ["\u001b", "\u0007", "\u202e", "\u009b"]) expect(out).not.toContain(sign);
  }
  const raw = await taskboard(["comments", "WEB-1", "--json"], as(keys.other));
  expect(JSON.parse(raw.out).comments.at(-1).body).toBe(nasty);

  const out = await taskboard(["files", "rm", other.attachment, "--yes"], as(keys.other));
  expect(out.out).toBe(`Moved attachment ${other.attachment} to the trash\n`);
  expect((await taskboard(["files", "WEB-1"], as(keys.other))).out).not.toContain("plan.txt");
}, 60_000);
