import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { configPath, readConfig, storedWorkspace, writeConfig } from "../config";
import { CliError, UsageError } from "../errors";
import { writeJson } from "../format";

export const help = `Usage: taskboard workspaces
       taskboard workspaces use <name>

List the workspaces saved on this computer, or choose the one commands use without -w. Add one with
taskboard login.

Options:
  --json            Output raw JSON (never the keys)
  -h, --help        Show help`;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, commonOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  const [action, name, ...rest] = positionals;
  if (action !== undefined && action !== "use") throw new UsageError(`Unknown action "${action}"`);
  if (rest.length || (action === "use" && !name)) throw new UsageError("workspaces use takes one name");
  const path = configPath();
  const config = readConfig(path);
  if (name) {
    storedWorkspace(config, name);
    config.default = name;
    writeConfig(config, path);
    if (!flags.json) process.stdout.write(`Now using ${name}.\n`);
    else writeJson({ default: name });
    return;
  }
  const saved = Object.entries(config.workspaces)
    .map(([name, { url }]) => ({ name, url, default: name === config.default }))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (flags.json) return writeJson(saved);
  if (!saved.length) throw new CliError("No workspace saved yet. Run `taskboard login --url <url>`.");
  const width = Math.max(...saved.map((item) => item.name.length));
  for (const item of saved) {
    process.stdout.write(`${item.default ? "*" : " "} ${item.name.padEnd(width)}  ${item.url}\n`);
  }
}
