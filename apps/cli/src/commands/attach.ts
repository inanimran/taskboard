import { markdownLinkOf } from "@taskboard/core/browser";
import { type CliOptions, commonFlags, commonOptions, flagString, parseCli, printHelp } from "../args";
import { createContext } from "../context";
import { describeError, UsageError } from "../errors";
import { interruptible, type Source, sendAll, sourcesOf, withPiped } from "../files";
import { formatBytes, printable, writeJson } from "../format";

export const help = `Usage: taskboard attach KEY-N <file...>
       taskboard attach KEY-N - --name <name>

Attach files to a task. Pass - to read one from stdin.

Options:
  --inline          Don't attach them; print links to use in notes or comments
  --name <name>     Another name for the file
  --json            Output raw JSON
  --url <url>       Server URL
  --token <token>   Agent key
  -w, --workspace <name>
                    A saved workspace
  -h, --help        Show help`;

const attachOptions = {
  ...commonOptions,
  inline: { type: "boolean" },
  name: { type: "string" },
} as const satisfies CliOptions;

export async function run(args: string[]): Promise<number> {
  const { values, positionals } = parseCli(args, attachOptions);
  const flags = commonFlags(values);
  if (flags.help) {
    printHelp(help);
    return 0;
  }
  const [key, ...paths] = positionals;
  if (!key || !paths.length) {
    throw new UsageError(
      "attach requires a task identifier and a file, e.g. taskboard attach WEB-1 plan.pdf",
    );
  }
  const name = flagString(values, "name");
  if (name !== undefined && paths.length > 1) throw new UsageError("--name works for one file");
  if (paths.includes("-") && (paths.length > 1 || !name)) {
    throw new UsageError("- (stdin) goes alone, and needs --name");
  }
  const inline = values.inline === true;
  const ctx = await createContext(flags);
  const onWait = () => void process.stderr.write("The server is busy with other uploads. Waiting…\n");
  let sources: Source[] = [];
  const results = await interruptible(async (signal) => {
    const send = async (found: Source[]) => {
      sources = found;
      return await sendAll(ctx.client.files, key, found, { attach: !inline, signal, onWait });
    };
    if (!paths.includes("-")) return await send(await sourcesOf(paths, name));
    // Before a long job is waited for, only to find that there is no such task.
    await ctx.client.tasks.get(key);
    return await withPiped(process.stdin, { name: name ?? "", signal }, (source) => send([source]));
  });
  let failed = false;
  const sent = [];
  for (const [index, result] of results.entries()) {
    const path = printable(sources[index]?.path ?? "");
    if (result && "file" in result) {
      const { file } = result.file;
      sent.push(result.file);
      if (ctx.json) continue;
      process.stdout.write(
        inline
          ? `${markdownLinkOf({ ...file, name: printable(file.name) })}\n`
          : `Attached ${printable(file.name)} (${formatBytes(file.size)})  ${printable(file.id)}\n`,
      );
      continue;
    }
    failed = true;
    const why = result ? describeError(result.error).message : "not sent";
    process.stderr.write(`error: ${path}: ${printable(why)}\n`);
  }
  if (ctx.json) writeJson(sent);
  return failed ? 1 : 0;
}
