import { type CliOptions, commonFlags, commonOptions, parseCli, printHelp, readStdinText } from "../args";
import { createContext } from "../context";
import { UsageError } from "../errors";
import { writeJson } from "../format";

export const help = `Usage: taskboard comment KEY-N "text"
       taskboard comment KEY-N -

Add a comment to a task. Pass - to read the comment body from stdin.

Write @WEB-12 in the comment to link another task.

Options:
  --question        Mark the comment as a question that needs the owner's answer
  --json            Output raw JSON
  --url <url>       Server URL
  --token <token>   API token
  -h, --help        Show help`;

const commentOptions = {
  ...commonOptions,
  question: { type: "boolean" },
} as const satisfies CliOptions;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, commentOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  const key = positionals[0];
  if (!key)
    throw new UsageError('comment requires a task identifier and text, e.g. taskboard comment WEB-1 "note"');
  const parts = positionals.slice(1);
  if (parts.length === 0) {
    throw new UsageError("comment requires text (or - to read stdin)");
  }
  const body = parts.length === 1 && parts[0] === "-" ? await readStdinText() : parts.join(" ");
  if (!body.trim()) throw new UsageError("comment text cannot be empty");
  const ctx = await createContext(flags);
  const comment = await ctx.client.comments.create(key, body, {
    needsAnswer: values.question === true,
  });
  if (ctx.json) {
    writeJson(comment);
    return;
  }
  process.stdout.write(`Commented on ${key}\n`);
}
