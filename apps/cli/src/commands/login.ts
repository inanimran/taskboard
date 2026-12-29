import { createClient } from "@taskboard/client";
import { commonFlags, commonOptions, flagString, parseCli, printHelp, readStdinText } from "../args";
import { configPath, readConfig, serverOf, validateName, validateUrl, writeConfig } from "../config";
import { CliError, UsageError } from "../errors";
import { writeJson } from "../format";
import { readSecret } from "../secret";

export const help = `Usage: taskboard login --url <url> [--name <name>]

Save an agent key for a workspace. The key says which workspace it is for; add another one by
running this again with another key. Without --token it asks for the key, or reads it from standard
input, so it stays out of your shell history:

  taskboard login --url https://tasks.example
  pass show taskboard | taskboard login --url https://tasks.example

Options:
  --url <url>       Server URL (required)
  --token <token>   The key ("-" reads it from standard input)
  --name <name>     What to call the workspace here (default: its address)
  --json            Output raw JSON
  -h, --help        Show help`;

async function readToken(flag: string | undefined): Promise<string> {
  const fromFlag = flag?.trim();
  if (fromFlag && fromFlag !== "-") return fromFlag;
  const typed = fromFlag !== "-" && process.stdin.isTTY;
  const token = (typed ? await readSecret("Agent key: ") : await readStdinText()).trim();
  if (!token) throw new CliError("No key given");
  if (/\s/.test(token)) throw new CliError("That is not one key: it has spaces or several lines");
  return token;
}

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, { ...commonOptions, name: { type: "string" } });
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  if (positionals.length > 0) throw new UsageError("login takes no positional arguments");
  if (flags.workspace) throw new UsageError("login takes no --workspace: the key says which one it is for");
  if (!flags.url) throw new UsageError("login requires --url <url>");
  const url = validateUrl(flags.url);
  const wantedName = flagString(values, "name");
  const path = configPath();
  // An unreadable file is reported before anybody types a key.
  const config = readConfig(path);
  const token = await readToken(flags.token);
  const me = await createClient({ baseUrl: url, token }).auth.me();
  const [workspace] = me.workspaces;
  if (!workspace) throw new CliError("The server did not say which workspace this key is for");
  const name = validateName(wantedName ?? workspace.slug);
  const before = Object.hasOwn(config.workspaces, name) ? config.workspaces[name] : undefined;
  if (before && serverOf(before.url) !== serverOf(url)) {
    throw new CliError(
      `"${name}" is already saved for ${before.url}. Choose another name for this one: --name <name>`,
    );
  }
  config.workspaces[name] = { url, token };
  const isDefault = config.default === null || config.default === name;
  if (isDefault) config.default = name;
  writeConfig(config, path);
  if (flags.json) {
    writeJson({ url, configPath: path, name, default: isDefault, workspace, token: me.token });
    return;
  }
  process.stdout.write(
    `Signed in to ${workspace.name} on ${url} with the key "${me.token?.name ?? ""}". Saved in ${path}.\n`,
  );
  if (!isDefault) {
    process.stdout.write(
      `Use it with \`-w ${name}\`, or for everything with \`taskboard workspaces use ${name}\`.\n`,
    );
  }
}
