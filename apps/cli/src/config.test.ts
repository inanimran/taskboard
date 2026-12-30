import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

  it("leaves what a link leads to alone, and says once that others can read it", () => {
    save();
    const target = join(dir, "shared.json");
    renameSync(configPath(), target);
    symlinkSync(target, configPath());
    const said: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((text) => {
      said.push(String(text));
      return true;
    });
    expect(resolveConnection()).toMatchObject(ACME);
    expect(said).toEqual([]);
    chmodSync(target, 0o644);
    for (let i = 0; i < 3; i += 1) expect(resolveConnection()).toMatchObject(ACME);
    expect(statSync(target).mode & 0o777).toBe(0o644);
    expect(lstatSync(configPath()).isSymbolicLink()).toBe(true);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain(`Others can read the keys in ${configPath()}. It is a link`);
    expect(said[0]).toContain(`chmod 600 "${target}"`);
  });

  // The rights do not stop root.
  it.skipIf(process.getuid?.() === 0)("says how to get back a file it may not read", () => {
    save();
    const folder = join(dir, "taskboard");
    chmodSync(configPath(), 0o000);
    expect(() => resolveConnection()).toThrow(`run: chmod 600 "${configPath()}"`);
    chmodSync(configPath(), 0o600);
    chmodSync(folder, 0o000);
    try {
      expect(() => resolveConnection()).toThrow(`run: chmod 700 "${folder}"`);
    } finally {
      chmodSync(folder, 0o700);
    }
    expect(resolveConnection()).toMatchObject(ACME);
  });

  it.skipIf(process.getuid?.() === 0)(
    "says that a closed folder is a folder, and which one on the way is closed",
    () => {
      mkdirSync(configPath(), { recursive: true });
      chmodSync(configPath(), 0o000);
      expect(() => resolveConnection()).toThrow(/is a folder. Move it away, then run `taskboard login/);
      expect(statSync(configPath()).mode & 0o777).toBe(0o000);
      chmodSync(configPath(), 0o700);
      chmodSync(dir, 0o000);
      try {
        expect(() => resolveConnection()).toThrow(`run: chmod 700 "${dir}"`);
      } finally {
        chmodSync(dir, 0o700);
      }
    },
  );

  it("names a link that leads nowhere or in a circle", () => {
    const folder = join(dir, "taskboard");
    mkdirSync(folder);
    symlinkSync(join(dir, "gone.json"), configPath());
    expect(() => resolveConnection()).toThrow(
      `${configPath()} is a link that leads to ${join(dir, "gone.json")}, which does not exist. Correct the link.`,
    );
    rmSync(configPath());
    symlinkSync(configPath(), join(folder, "other"));
    symlinkSync(join(folder, "other"), configPath());
    expect(() => resolveConnection()).toThrow(`${configPath()} is a link that leads back to itself`);
    // The same for the folder it is in.
    rmSync(folder, { recursive: true });
    symlinkSync(join(dir, "gone"), folder);
    expect(() => resolveConnection()).toThrow(
      `${folder}, on the way to the config file, is a link that leads to`,
    );
    rmSync(folder);
    symlinkSync(folder, folder);
    expect(() => resolveConnection()).toThrow(
      `${folder}, on the way to the config file, is a link that leads back`,
    );
  });

  it("names the file that is where a folder should be", () => {
    writeFileSync(join(dir, "taskboard"), "tb_secret");
    expect(() => resolveConnection()).toThrow(
      `${join(dir, "taskboard")} is a file, not a folder. Move that file away`,
    );
    vi.stubEnv("XDG_CONFIG_HOME", join(dir, "taskboard", "deeper"));
    expect(() => resolveConnection()).toThrow(`${join(dir, "taskboard")} is a file, not a folder`);
  });

  it("names that file also when a link leads through it", () => {
    const folder = join(dir, "taskboard");
    const file = join(dir, "plain");
    mkdirSync(folder);
    writeFileSync(file, "");
    const named = `${file} is a file, not a folder`;
    symlinkSync(join(file, "config.json"), configPath());
    expect(() => resolveConnection()).toThrow(named);
    rmSync(configPath());
    symlinkSync("../plain/deeper/config.json", configPath());
    expect(() => resolveConnection()).toThrow(named);
    // By way of a second link, and with the folder itself as the link.
    rmSync(configPath());
    symlinkSync(join(file, "x"), join(dir, "first"));
    symlinkSync(join(dir, "first"), configPath());
    expect(() => resolveConnection()).toThrow(named);
    rmSync(folder, { recursive: true });
    symlinkSync(join(file, "sub"), folder);
    expect(() => resolveConnection()).toThrow(named);
  });

  it("says what to do about a file that is a folder or broken, without showing what is in it", () => {
    mkdirSync(configPath(), { recursive: true });
    chmodSync(configPath(), 0o755);
    expect(() => resolveConnection()).toThrow(/is a folder. Move it away, then run `taskboard login/);
    // Its rights are as they were, so it can still be opened to see what it is.
    expect(statSync(configPath()).mode & 0o777).toBe(0o755);
    rmSync(configPath(), { recursive: true });
    for (const [text, reason] of [
      ["tb_secret", /is not valid JSON.*move it away and run `taskboard login/],
      ['["tb_secret"]', /has to hold a JSON object.*move it away/],
      ['{"workspaces":{"acme":{"token":"tb_secret"}}}', /"acme" needs a url and a token.*move it away/],
    ] as const) {
      writeFileSync(configPath(), text);
      expect(() => resolveConnection()).toThrow(reason);
      expect(() => resolveConnection()).not.toThrow(/tb_secret/);
    }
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
              workspaces: [{ id: `id-${slug}`, slug, name: `The ${slug} team` }],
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
    expect(readConfig()).toEqual({
      default: "acme",
      workspaces: { acme: { ...ACME, id: "id-acme" }, home: { ...HOME, id: "id-home" } },
    });
    expect(statSync(configPath()).mode & 0o777).toBe(0o600);
    expect(out).not.toContain("tb_");

    await login.run(["--url", HOME.url, "--token", "tb_new"]);
    expect(readConfig().workspaces.home).toEqual({ ...HOME, token: "tb_new", id: "id-home" });
  });

  it("asks for another name when two servers have a workspace at the same address", async () => {
    writeConfig({ default: "main", workspaces: { main: ACME } });
    answer("main");
    await expect(login.run(["--url", HOME.url, "--token", HOME.token])).rejects.toThrow(/--name <name>/);
    expect(readConfig().workspaces).toEqual({ main: ACME });
    await login.run(["--url", HOME.url, "--token", HOME.token, "--name", "home"]);
    expect(readConfig().workspaces).toEqual({ main: ACME, home: { ...HOME, id: "id-main" } });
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

  it("never replaces a saved key by one for another server unasked, whatever it is called", async () => {
    for (const [name, slug] of [
      [undefined, "acme"],
      ["acme", "home"],
      ["acme", "acme"],
    ] as const) {
      save();
      answer(slug);
      const args = ["--url", HOME.url, "--token", "tb_other", ...(name ? ["--name", name] : [])];
      await expect(login.run(args)).rejects.toThrow(/already saved here for another workspace.*--replace/);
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
