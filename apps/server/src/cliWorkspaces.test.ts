import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
