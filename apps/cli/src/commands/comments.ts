import type { TaskComment } from "@taskboard/client";
import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { createContext, loadDisplay } from "../context";
import { UsageError } from "../errors";
import { displayActor, formatTimestamp, writeJson } from "../format";

export const help = `Usage: taskboard comments KEY-N

List all comments on a task, oldest first.

Comments may contain @WEB-12 mentions linking other tasks.

Options:
  --json            Output raw JSON
  --url <url>       Server URL
  --token <token>   Agent key
  -w, --workspace <name>
                    A saved workspace
  -h, --help        Show help`;

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, commonOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  const key = positionals[0];
  if (!key) throw new UsageError("comments requires a task identifier (KEY-N)");
  if (positionals.length > 1) throw new UsageError("comments takes one task identifier");
  const ctx = await createContext(flags);
  const comments: TaskComment[] = [];
  let total = 0;
  let offset = 0;
  while (true) {
    const page = await ctx.client.comments.list(key, { limit: 500, offset });
    total = page.total;
    comments.push(...page.comments);
    offset += page.comments.length;
    if (offset >= total || page.comments.length === 0) break;
  }
  if (ctx.json) {
    writeJson({ comments, total });
    return;
  }
  if (comments.length === 0) {
    process.stdout.write("No comments.\n");
    return;
  }
  const { timezone: tz, timeFormat } = await loadDisplay(ctx.server);
  const lines: string[] = [];
  for (const comment of comments) {
    const author = displayActor(comment.authorLabel);
    lines.push(
      `${ctx.colors.cyan(`@${author}`)} ${ctx.colors.dim(formatTimestamp(comment.createdAt, tz, timeFormat))}`,
    );
    for (const line of comment.body.split("\n")) lines.push(`  ${line}`);
    const suggestions = comment.suggestedAnswers ?? [];
    if (suggestions.length) {
      lines.push(`  ${ctx.colors.dim("suggestions:")} ${suggestions.join(", ")}`);
    }
    const mentions = comment.mentions ?? [];
    if (mentions.length) {
      lines.push(
        `  ${ctx.colors.dim("mentions:")} ${mentions
          .map((mention) => (mention.deleted ? `${mention.text} (deleted)` : mention.identifier))
          .join(", ")}`,
      );
    }
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}
