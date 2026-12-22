import { createClient, type MeResponse } from "@taskboard/client";
import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { configPath, validateUrl, writeConfig } from "../config";
import { UsageError } from "../errors";
import { writeJson } from "../format";

export const help = `Usage: taskboard login --url <url> --token <token>

Verify an API token with GET /auth/me and save it to the config file
($XDG_CONFIG_HOME/taskboard/config.json, default ~/.config/taskboard/config.json).

Options:
  --url <url>       Server URL (required)
  --token <token>   API token (required; never printed)
  --json            Output raw JSON
  -h, --help        Show help`;

function describeMe(me: MeResponse): string {
  if (me.token) return `token "${me.token.name}"`;
  if (me.user) return `user "${me.user.username}"`;
  return "authenticated user";
}

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, commonOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  if (positionals.length > 0) throw new UsageError("login takes no positional arguments");
  if (!flags.url) throw new UsageError("login requires --url <url>");
  if (!flags.token) throw new UsageError("login requires --token <token>");
  const url = validateUrl(flags.url);
  const token = flags.token.trim();
  if (!token) throw new UsageError("login requires a non-empty --token");
  const client = createClient({ baseUrl: url, token });
  const me = await client.auth.me();
  const path = configPath();
  writeConfig({ url, token }, path);
  if (flags.json) {
    writeJson({ url, configPath: path, me });
    return;
  }
  process.stdout.write(`Logged in to ${url} as ${describeMe(me)}.\nSaved config to ${path}.\n`);
}
