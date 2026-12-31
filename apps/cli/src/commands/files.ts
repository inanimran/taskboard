import type { TaskAttachment, TaskFile } from "@taskboard/client";
import { findFileLinks } from "@taskboard/core/browser";
import { type CliOptions, commonFlags, commonOptions, flagString, parseCli, printHelp } from "../args";
import { confirm } from "../confirm";
import { type CommandContext, createContext } from "../context";
import { CliError, UsageError } from "../errors";
import { codeOf, interruptible, receive, save } from "../files";
import { formatBytes, printable, renderTable, writeJson } from "../format";

export const help = `Usage: taskboard files KEY-N
       taskboard files get <file-id> [-o <path>] [--force]
       taskboard files rm <attachment-id> [--yes]

List the files of a task, download one, or take an attachment off its task.
A download keeps its name and goes into this folder.

Options:
  -o, --output <path>
                    Another file or folder; - writes to stdout
  --force           Replace a file that is there already
  --yes, -y         Skip confirmation
  --json            Output raw JSON
  --url <url>       Server URL
  --token <token>   Agent key
  -w, --workspace <name>
                    A saved workspace
  -h, --help        Show help`;

const filesOptions = {
  ...commonOptions,
  output: { type: "string", short: "o" },
  force: { type: "boolean" },
  yes: { type: "boolean", short: "y" },
} as const satisfies CliOptions;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, filesOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  const [first, second, ...more] = positionals;
  const isGet = first === "get";
  const isRemove = first === "rm";
  if (!first || more.length || (second !== undefined && !isGet && !isRemove)) {
    throw new UsageError("files takes a task identifier (KEY-N), or get or rm with an id");
  }
  if ((isGet || isRemove) && !second) {
    throw new UsageError(`files ${first} requires ${isGet ? "a file" : "an attachment"} id`);
  }
  const output = flagString(values, "output");
  if (!isGet && (output !== undefined || values.force)) {
    throw new UsageError("-o and --force only go with files get");
  }
  if (output === "") throw new UsageError("-o needs a path");
  const ctx = await createContext(flags);
  if (isGet) return await get(ctx, second as string, { output, force: values.force === true });
  if (isRemove) return await remove(ctx, second as string, values.yes === true);
  await list(ctx, first);
}

async function get(
  ctx: CommandContext,
  ref: string,
  opts: { output: string | undefined; force: boolean },
): Promise<void> {
  if (opts.output === "-" && process.stdout.isTTY) {
    throw new CliError("Not writing a file to the terminal. Pipe it somewhere, or pass a path to -o");
  }
  await interruptible(async (signal) => {
    const file = await ctx.client.files.open(findFileLinks(ref)[0] ?? ref, signal);
    if (opts.output === "-") {
      await receive(file, process.stdout, { signal, end: false }).catch((err: unknown) => {
        // Whoever reads it has seen enough, as `head` does.
        if (codeOf(err) !== "EPIPE") throw err;
      });
      return;
    }
    const { path, size } = await save(file, { ...opts, signal });
    if (ctx.json) writeJson({ path, size });
    else process.stdout.write(`Saved ${printable(path)} (${formatBytes(size)})\n`);
  });
}

async function remove(ctx: CommandContext, id: string, isSure: boolean): Promise<void> {
  if (!isSure) {
    if (!process.stdin.isTTY) {
      throw new CliError("Refusing to delete without --yes when stdin is not a TTY");
    }
    if (!(await confirm(`Move attachment ${printable(id)} to the trash?`))) {
      process.stdout.write("Cancelled.\n");
      return;
    }
  }
  await ctx.client.files.removeAttachment(id);
  if (ctx.json) writeJson({ deleted: id });
  else process.stdout.write(`Moved attachment ${printable(id)} to the trash\n`);
}

async function list(ctx: CommandContext, key: string): Promise<void> {
  const { attachments = [], files: inNotes = [] } = await ctx.client.tasks.get(key);
  const inComments: TaskFile[] = [];
  for (let offset = 0; ; ) {
    const page = await ctx.client.comments.list(key, { limit: 500, offset });
    inComments.push(...page.comments.flatMap((comment) => comment.files ?? []));
    offset += page.comments.length;
    if (!page.comments.length || offset >= page.total) break;
  }
  if (ctx.json) {
    writeJson({ attachments, inNotes, inComments });
    return;
  }
  const rows = [
    ...attachments.map(({ id, file }: TaskAttachment) => ({ file, where: "attached", attachment: id })),
    ...inNotes.map((file) => ({ file, where: "notes", attachment: "-" })),
    ...inComments.map((file) => ({ file, where: "comment", attachment: "-" })),
  ].map(({ file, where, attachment }) =>
    [file.name, formatBytes(file.size), where, file.id, attachment].map(printable),
  );
  if (!rows.length) {
    process.stdout.write("No files.\n");
    return;
  }
  process.stdout.write(`${renderTable(["NAME", "SIZE", "WHERE", "FILE ID", "ATTACHMENT ID"], rows)}\n`);
}
