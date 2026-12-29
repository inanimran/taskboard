import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as login from "./commands/login";
import * as workspaces from "./commands/workspaces";
import { configPath, readConfig, resolveConnection, writeConfig } from "./config";
import { CliError, UsageError } from "./errors";

const ACME = { url: "http://one.example:4820", token: "tb_acme" };
const HOME = { url: "http://two.example:4820", token: "tb_home" };

let dir: string;
let out: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "taskboard-cli-"));
  vi.stubEnv("XDG_CONFIG_HOME", dir);
  for (const name of ["TASKBOARD_URL", "TASKBOARD_TOKEN", "TASKBOARD_WORKSPACE"]) vi.stubEnv(name, undefined);
  out = "";
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    out += String(text);
    return true;
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const save = () => writeConfig({ default: "acme", workspaces: { acme: ACME, home: HOME } });

describe("which key and workspace a command uses", () => {
  it("is the default one, the one from the environment, or the one named", () => {
    save();
    expect(resolveConnection()).toEqual({ ...ACME, ref: "_self" });
    vi.stubEnv("TASKBOARD_WORKSPACE", "home");
    expect(resolveConnection()).toEqual({ ...HOME, ref: "_self" });
    expect(resolveConnection({ workspace: "acme" })).toEqual({ ...ACME, ref: "_self" });
    expect(() => resolveConnection({ workspace: "nope" })).toThrow(
      'No workspace "nope" here. Saved: acme, home.',
    );
    expect(() => resolveConnection({ workspace: "constructor" })).toThrow(CliError);
  });

  it("needs no file for a key from the environment, and lets the server check a workspace named with it", () => {
    vi.stubEnv("TASKBOARD_URL", "http://ci.example/");
    vi.stubEnv("TASKBOARD_TOKEN", "tb_ci");
    // A broken file must not matter either.
    mkdirSync(join(dir, "taskboard"));
    writeFileSync(configPath(), "{");
    expect(resolveConnection()).toEqual({ url: "http://ci.example", token: "tb_ci", ref: "_self" });
    expect(resolveConnection({ workspace: "acme" })).toMatchObject({ token: "tb_ci", ref: "acme" });
    expect(resolveConnection({ url: "http://a.example", token: "tb_flag" })).toMatchObject({
      token: "tb_flag",
    });
  });

  it("takes a key and its server from the same place, in every mix of flags, environment and file", () => {
    const urls = [undefined, ACME.url, HOME.url, `${ACME.url}/below`];
    const names = [undefined, "acme", "home"];
    let sent = 0;
    let refused = 0;
    for (const flagUrl of urls)
      for (const envUrl of urls)
        for (const flagToken of [undefined, "tb_flag"])
          for (const envToken of [undefined, "tb_env"])
            for (const flagName of names)
              for (const envName of names)
                for (const saved of [null, "acme", "home"]) {
                  writeConfig({ default: saved, workspaces: { acme: ACME, home: HOME } });
                  vi.stubEnv("TASKBOARD_URL", envUrl);
                  vi.stubEnv("TASKBOARD_TOKEN", envToken);
                  vi.stubEnv("TASKBOARD_WORKSPACE", envName);
                  // Written out on its own: which key is meant, and the only server it may go to.
                  const name = flagName ?? envName ?? saved;
                  const stored = name === "acme" ? ACME : name === "home" ? HOME : undefined;
                  const [token, itsServer] = flagToken
                    ? [flagToken, flagUrl]
                    : envToken
                      ? [envToken, envUrl]
                      : [stored?.token, stored?.url];
                  const asked = flagUrl ?? envUrl;
                  const fits = token && itsServer && (asked === undefined || asked === itsServer);
                  const expected = fits ? { token, url: itsServer } : "refused";
                  let found: unknown = "refused";
                  try {
                    const { token, url } = resolveConnection({
                      url: flagUrl,
                      token: flagToken,
                      workspace: flagName,
                    });
                    found = { token, url };
                  } catch (err) {
                    expect(err).toBeInstanceOf(CliError);
                  }
                  const mix = { flagUrl, envUrl, flagToken, envToken, flagName, envName, saved };
                  expect(found, JSON.stringify(mix)).toEqual(expected);
                  if (fits) sent += 1;
                  else refused += 1;
                }
    expect([sent + refused, sent > 100, refused > 100]).toEqual([4 * 4 * 2 * 2 * 3 * 3 * 3, true, true]);
  });

  it("names what is missing next to a key given directly", () => {
    save();
    vi.stubEnv("TASKBOARD_TOKEN", "tb_env");
    expect(() => resolveConnection()).toThrow("Set TASKBOARD_URL as well");
    expect(() => resolveConnection({ token: "tb_flag" })).toThrow(/--url.*TASKBOARD_URL/);
  });

  it("makes a file that others can read private, and says so once", () => {
    save();
    const said: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
    for (const mode of [0o644, 0o640, 0o604]) {
      chmodSync(configPath(), mode);
      expect(resolveConnection()).toMatchObject(ACME);
      expect(statSync(configPath()).mode & 0o777).toBe(0o600);
      resolveConnection();
    }
    expect(said).toEqual(Array(3).fill(`Others could read the keys in ${configPath()}. Now only you can.\n`));
  });

  it("never sends a saved key to another server", () => {
    save();
    expect(resolveConnection({ url: "http://one.example:4820/" })).toMatchObject({ token: "tb_acme" });
    expect(() => resolveConnection({ url: "http://two.example:4820" })).toThrow(/Refusing to send the key/);
    vi.stubEnv("TASKBOARD_URL", "http://two.example:4820");
    expect(() => resolveConnection()).toThrow(/Refusing to send the key/);
    expect(resolveConnection({ workspace: "home" })).toMatchObject(HOME);
    vi.stubEnv("TASKBOARD_TOKEN", "tb_env");
    expect(resolveConnection()).toEqual({ url: "http://two.example:4820", token: "tb_env", ref: "_self" });
  });

  it("says what to do when nothing is saved or the file is an old one", () => {
    expect(() => resolveConnection()).toThrow(/Not signed in. Run `taskboard login/);
    writeConfig({ default: null, workspaces: { acme: ACME } });
    expect(() => resolveConnection()).toThrow(/No workspace chosen/);
    writeFileSync(configPath(), JSON.stringify(ACME));
    expect(() => resolveConnection()).toThrow(/is from an older version/);
  });
});

describe("login", () => {
  const answer = (slug: string, status = 200) => {
    const fetch = vi.fn<(input: string | URL | Request, init?: RequestInit) => Promise<Response>>(async () =>
      Response.json(
        status === 200
          ? {
              user: null,
              token: { id: "t1", name: "laptop", prefix: "x" },
              workspaces: [{ id: "w1", slug, name: `The ${slug} team` }],
            }
          : { error: { code: "unauthorized", message: "Invalid or revoked API token" } },
        { status },
      ),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  it("saves each key under its workspace's address, readable by nobody else, and keeps the default", async () => {
    answer("acme");
    await login.run(["--url", ACME.url, "--token", ACME.token]);
    expect(out).toContain("Signed in to The acme team");
    answer("home");
    await login.run(["--url", HOME.url, "--token", HOME.token]);
    expect(out).toContain("taskboard workspaces use home");
    expect(readConfig()).toEqual({ default: "acme", workspaces: { acme: ACME, home: HOME } });
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
    expect(out).not.toContain("tb_");

    await login.run(["--url", HOME.url, "--token", "tb_new"]);
    expect(readConfig().workspaces.home).toEqual({ ...HOME, token: "tb_new" });
  });

  it("asks for another name when two servers have a workspace at the same address", async () => {
    writeConfig({ default: "main", workspaces: { main: ACME } });
    answer("main");
    await expect(login.run(["--url", HOME.url, "--token", HOME.token])).rejects.toThrow(/--name <name>/);
    expect(readConfig().workspaces).toEqual({ main: ACME });
    await login.run(["--url", HOME.url, "--token", HOME.token, "--name", "home"]);
    expect(readConfig().workspaces).toEqual({ main: ACME, home: HOME });
  });

  it("saves nothing when the server refuses the key, and leaves an old file alone", async () => {
    answer("acme", 401);
    await expect(login.run(["--url", ACME.url, "--token", "tb_bad"])).rejects.toThrow(/Invalid or revoked/);
    expect(readConfig().workspaces).toEqual({});
    mkdirSync(join(dir, "taskboard"));
    const old = JSON.stringify(ACME);
    writeFileSync(configPath(), old);
    const fetch = answer("acme");
    await expect(login.run(["--url", ACME.url, "--token", ACME.token])).rejects.toThrow(/older version/);
    expect(fetch).not.toHaveBeenCalled();
    expect(readFileSync(configPath(), "utf8")).toBe(old);
  });

  it("never replaces a saved key by one for another server, whatever it is called", async () => {
    for (const [name, slug] of [
      [undefined, "acme"],
      ["acme", "home"],
      ["acme", "acme"],
    ] as const) {
      save();
      answer(slug);
      const args = ["--url", HOME.url, "--token", "tb_other", ...(name ? ["--name", name] : [])];
      await expect(login.run(args)).rejects.toThrow(/already saved for/);
      expect(readConfig().workspaces).toEqual({ acme: ACME, home: HOME });
    }
  });

  it("needs a server, and takes no workspace", async () => {
    await expect(login.run([])).rejects.toThrow(UsageError);
    await expect(login.run(["--url", ACME.url, "-w", "acme"])).rejects.toThrow(/takes no --workspace/);
  });
});

describe("workspaces", () => {
  it("lists the saved ones without their keys, and switches", async () => {
    save();
    await workspaces.run([]);
    expect(out).toBe("* acme  http://one.example:4820\n  home  http://two.example:4820\n");
    await workspaces.run(["use", "home"]);
    expect(readConfig()).toEqual({ default: "home", workspaces: { acme: ACME, home: HOME } });
    out = "";
    await workspaces.run(["--json"]);
    expect(JSON.parse(out)).toEqual([
      { name: "acme", url: ACME.url, default: false },
      { name: "home", url: HOME.url, default: true },
    ]);
    await expect(workspaces.run(["use", "nope"])).rejects.toThrow(/No workspace "nope" here/);
    await expect(workspaces.run(["drop", "home"])).rejects.toThrow(UsageError);
  });
});
