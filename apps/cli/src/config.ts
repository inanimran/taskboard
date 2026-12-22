import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createClient, type TaskboardClient } from "@taskboard/client";
import { CliError } from "./errors";

export type StoredConfig = { url?: string; token?: string };

export type ConnectionFlags = { url?: string; token?: string };

/** `$XDG_CONFIG_HOME/taskboard/config.json`, defaulting to `~/.config/taskboard/config.json`. */
export function configPath(env: NodeJS.ProcessEnv = process.env): string {
  const xdg = env.XDG_CONFIG_HOME?.trim();
  const base = xdg && xdg.length > 0 ? xdg : join(env.HOME?.trim() || homedir(), ".config");
  return join(base, "taskboard", "config.json");
}

export function readConfig(path: string = configPath()): StoredConfig {
  if (!existsSync(path)) return {};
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
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new CliError(`Invalid config file ${path}: expected a JSON object`);
  }
  const record = parsed as Record<string, unknown>;
  return {
    ...(typeof record.url === "string" && record.url ? { url: record.url } : {}),
    ...(typeof record.token === "string" && record.token ? { token: record.token } : {}),
  };
}

export function writeConfig(config: { url: string; token: string }, path: string = configPath()): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const body = `${JSON.stringify({ url: config.url, token: config.token }, null, 2)}\n`;
  writeFileSync(path, body, { mode: 0o600 });
  chmodSync(path, 0o600);
}

export function validateUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(trimmed)) {
    throw new CliError(`Invalid server URL "${url}": expected http:// or https://`);
  }
  return trimmed;
}

export function originOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.origin === "null" ? null : parsed.origin;
  } catch {
    return null;
  }
}

/** Flags override environment variables, which override the config file. */
export function resolveConnection(flags: ConnectionFlags = {}): { url: string; token: string } {
  const file = readConfig();
  const explicitUrl = flags.url?.trim() || process.env.TASKBOARD_URL?.trim() || undefined;
  const storedUrl = file.url?.trim();
  const rawUrl = explicitUrl || storedUrl;
  if (!rawUrl) {
    throw new CliError(
      "No server URL configured. Set TASKBOARD_URL, pass --url, or run `taskboard login --url <url> --token <token>`.",
    );
  }
  const url = validateUrl(rawUrl);
  const explicitToken = flags.token?.trim() || process.env.TASKBOARD_TOKEN?.trim() || undefined;
  const storedToken = file.token?.trim() || undefined;
  let token = explicitToken;
  if (!token && storedToken) {
    const urlOrigin = originOf(url);
    const sameStoredOrigin =
      explicitUrl === undefined ||
      (storedUrl !== undefined && urlOrigin !== null && urlOrigin === originOf(storedUrl));
    if (sameStoredOrigin) token = storedToken;
  }
  if (!token) {
    if (explicitUrl !== undefined && storedToken) {
      throw new CliError(
        `Refusing to send the token stored for ${storedUrl ?? "another server"} to ${url}. Pass --token or set TASKBOARD_TOKEN for this server.`,
      );
    }
    throw new CliError(
      "No API token configured. Set TASKBOARD_TOKEN, pass --token, or run `taskboard login --url <url> --token <token>`.",
    );
  }
  return { url, token };
}

export function createClientFor(flags: ConnectionFlags = {}): {
  client: TaskboardClient;
  url: string;
} {
  const { url, token } = resolveConnection(flags);
  return { client: createClient({ baseUrl: url, token }), url };
}
