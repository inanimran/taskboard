import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createClient, OWN_WORKSPACE, type TaskboardClient, type WorkspaceClient } from "@taskboard/client";
import { CliError } from "./errors";

/** One workspace this computer can use: the server it is on, and a key for it. */
export type StoredWorkspace = { url: string; token: string };
/** `workspaces` by the name to pass to `-w`, which starts out as the workspace's address. */
export type StoredConfig = { default: string | null; workspaces: Record<string, StoredWorkspace> };

export type ConnectionFlags = { url?: string; token?: string; workspace?: string };

export type Connection = {
  url: string;
  token: string;
  /** How requests name the workspace: what was asked for, or whichever one the key is for. */
  ref: string;
};

const NAME = /^[a-z0-9][a-z0-9_.-]*$/i;

/** `$XDG_CONFIG_HOME/taskboard/config.json`, defaulting to `~/.config/taskboard/config.json`. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg && xdg.length > 0 ? xdg : join(env.HOME?.trim() || homedir(), ".config");
  return join(base, "taskboard", "config.json");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The file holds keys. When others on this computer could read it, that ends here, and is said. */
function keepPrivate(path: string): void {
  // Windows has no such rights; Node shows made-up ones there.
  if (process.platform === "win32" || (statSync(path).mode & 0o077) === 0) return;
  try {
    chmodSync(path, 0o600);
    process.stderr.write(`Others could read the keys in ${path}. Now only you can.\n`);
  } catch {
    process.stderr.write(`Others can read the keys in ${path}, and its rights could not be changed.\n`);
  }
}

export function readConfig(path: string = configPath()): StoredConfig {
  if (!existsSync(path)) return { default: null, workspaces: {} };
  keepPrivate(path);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    throw new CliError(
      `Could not read config file ${path}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new CliError(`Invalid config file ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(parsed)) throw new CliError(`Invalid config file ${path}: expected a JSON object`);
  if (!("workspaces" in parsed) && ("token" in parsed || "url" in parsed)) {
    throw new CliError(
      `The config file ${path} is from an older version, which knew one key without its workspace. Move it away, then run \`taskboard login --url <url>\` with a key from the server's Settings.`,
    );
  }
  const workspaces: Record<string, StoredWorkspace> = {};
  for (const [name, entry] of Object.entries(isRecord(parsed.workspaces) ? parsed.workspaces : {})) {
    if (!isRecord(entry) || typeof entry.url !== "string" || typeof entry.token !== "string") {
      throw new CliError(`Invalid config file ${path}: "${name}" needs a url and a token`);
    }
    workspaces[name] = { url: entry.url, token: entry.token };
  }
  const chosen = typeof parsed.default === "string" ? parsed.default : null;
  return { default: chosen, workspaces };
}

export function writeConfig(config: StoredConfig, path: string = configPath()): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  // Written beside it first, so an interrupted write never leaves half a file without the keys.
  const next = `${path}.new`;
  writeFileSync(next, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, path);
}

export function validateUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(trimmed) || !URL.canParse(trimmed)) {
    throw new CliError(`Invalid server URL "${url}": expected http:// or https://`);
  }
  return trimmed;
}

export function validateName(name: string): string {
  const value = name.trim();
  if (!NAME.test(value)) {
    throw new CliError(`Invalid name "${name}": use letters, numbers, dots, dashes and underscores`);
  }
  return value;
}

/** The saved workspace with this name, or a message that lists the ones there are. */
export function storedWorkspace(config: StoredConfig, name: string): StoredWorkspace {
  const found = Object.hasOwn(config.workspaces, name) ? config.workspaces[name] : undefined;
  if (found) return found;
  const names = Object.keys(config.workspaces).sort();
  throw new CliError(
    names.length
      ? `No workspace "${name}" here. Saved: ${names.join(", ")}. Add it with \`taskboard login\`.`
      : `No workspace "${name}" here. Add it with \`taskboard login --url <url>\`.`,
  );
}

const given = (...values: (string | undefined)[]): string | undefined =>
  values.map((value) => value?.trim()).find((value) => value);

/** Which server a URL means, so that two ways of writing it compare equal; a path counts too. */
export function serverOf(url: string): string {
  const { origin, pathname } = new URL(validateUrl(url));
  return `${origin}${pathname.replace(/\/+$/, "")}`;
}

/**
 * Flags win over the environment, which wins over the config file. A key and its server always come
 * from the same place: a key from a flag goes to the URL from a flag, one from the environment to
 * TASKBOARD_URL, and a saved one to the server it was saved for. So no mix of them can send a key to
 * a server it was not meant for.
 *
 * A key given directly decides the workspace by itself, without reading the file or asking first.
 * Naming a workspace as well makes the server check that the key is for that one.
 */
export function resolveConnection(flags: ConnectionFlags = {}): Connection {
  const flag = { url: given(flags.url), token: given(flags.token) };
  const env = { url: given(process.env.TASKBOARD_URL), token: given(process.env.TASKBOARD_TOKEN) };
  const name = given(flags.workspace, process.env.TASKBOARD_WORKSPACE);
  const ref = name ?? OWN_WORKSPACE;

  if (flag.token) {
    if (!flag.url) {
      throw new CliError(
        "A key given with --token needs its server given with --url. Or set TASKBOARD_URL and TASKBOARD_TOKEN together.",
      );
    }
    return { url: validateUrl(flag.url), token: flag.token, ref };
  }
  if (env.token) {
    if (!env.url) {
      throw new CliError("TASKBOARD_TOKEN is set without its server. Set TASKBOARD_URL as well.");
    }
    if (flag.url && serverOf(flag.url) !== serverOf(env.url)) {
      throw new CliError(
        `Refusing to send the key from TASKBOARD_TOKEN, which goes with TASKBOARD_URL, to ${validateUrl(flag.url)}. Pass --token for that server.`,
      );
    }
    return { url: validateUrl(env.url), token: env.token, ref };
  }

  const config = readConfig();
  const chosen = name ?? config.default;
  if (chosen === null) {
    throw new CliError(
      Object.keys(config.workspaces).length
        ? "No workspace chosen. Pass -w <name>, or run `taskboard workspaces use <name>`."
        : "Not signed in. Run `taskboard login --url <url>`, or set TASKBOARD_URL and TASKBOARD_TOKEN.",
    );
  }
  const stored = storedWorkspace(config, chosen);
  const wanted = flag.url ?? env.url;
  if (wanted && serverOf(wanted) !== serverOf(stored.url)) {
    throw new CliError(
      `Refusing to send the key saved for ${stored.url} to ${validateUrl(wanted)}, which ${flag.url ? "--url" : "TASKBOARD_URL"} names. Pass --url and --token for that server.`,
    );
  }
  return { url: validateUrl(stored.url), token: stored.token, ref: OWN_WORKSPACE };
}

export function createClientFor(flags: ConnectionFlags = {}): {
  server: TaskboardClient;
  client: WorkspaceClient;
  url: string;
} {
  const { url, token, ref } = resolveConnection(flags);
  const server = createClient({ baseUrl: url, token });
  return { server, client: server.workspace(ref), url };
}
