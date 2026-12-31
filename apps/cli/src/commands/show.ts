import type { TaskTreeNode } from "@taskboard/client";
import { commonFlags, commonOptions, parseCli, printHelp } from "../args";
import { createContext, loadDisplay } from "../context";
import { UsageError } from "../errors";
import {
  type Colors,
  displayActor,
  dueDisplay,
  formatBytes,
  formatDueAbsolute,
  formatTimestamp,
  printable,
  toneColor,
  writeJson,
} from "../format";
import { displayPropertyValue } from "../properties";
import { createResolver } from "../resolve";

export const help = `Usage: taskboard show KEY-N

Show a task: fields, assignee, labels, mentions, notes, attachments, subtasks and the last 5 comments.

Write @WEB-12 in notes or comments to link another task.

Options:
  --json            Output raw JSON
  --url <url>       Server URL
  --token <token>   Agent key
  -w, --workspace <name>
                    A saved workspace
  -h, --help        Show help`;

function renderTree(nodes: TaskTreeNode[], colors: Colors, depth = 0): string[] {
  const lines: string[] = [];
  for (const node of nodes) {
    const box = node.status === "done" ? "[x]" : "[ ]";
    const indent = "  ".repeat(depth);
    const title = node.title ?? "(untitled)";
    const assignee = node.assignee ? ` ${colors.dim(`@${node.assignee.username}`)}` : "";
    const line = `${indent}${box} ${node.identifier}  ${title}${assignee}`;
    lines.push(node.status === "done" ? colors.dim(line) : line);
    lines.push(...renderTree(node.subtasks, colors, depth + 1));
  }
  return lines;
}

export async function run(args: string[]): Promise<void> {
  const { values, positionals } = parseCli(args, commonOptions);
  const flags = commonFlags(values);
  if (flags.help) return printHelp(help);
  const key = positionals[0];
  if (!key) throw new UsageError("show requires a task identifier (KEY-N)");
  if (positionals.length > 1) throw new UsageError("show takes one task identifier");
  const ctx = await createContext(flags);
  const client = ctx.client;
  const task = await client.tasks.get(key);
  const resolver = createResolver(ctx);
  const parentPromise = task.parentTaskId ? client.tasks.get(task.parentTaskId) : Promise.resolve(null);
  const commentsPromise = (async () => {
    const first = await client.comments.list(key, { limit: 5, offset: 0 });
    if (first.total <= 5) return { comments: first.comments, total: first.total };
    const last = await client.comments.list(key, { limit: 5, offset: first.total - 5 });
    return { comments: last.comments, total: first.total };
  })();
  const [boards, stages, subtasks, comments, parent, display, properties] = await Promise.all([
    resolver.boards(),
    resolver.stages(task.boardId),
    client.tasks.tree(key),
    commentsPromise,
    parentPromise,
    loadDisplay(ctx.server),
    client.properties.list(task.boardId),
  ]);
  const { timezone: tz, timeFormat } = display;
  const board = boards.find((item) => item.id === task.boardId) ?? null;
  const stage = task.stageId ? (stages.find((item) => item.id === task.stageId) ?? null) : null;
  if (ctx.json) {
    writeJson({ task, board, stage, subtasks, comments: comments.comments, properties });
    return;
  }
  const colors = ctx.colors;
  const lines: string[] = [];
  const field = (label: string, value: string): void => {
    lines.push(`${colors.dim(label.padEnd(10))} ${value}`);
  };
  lines.push(`${colors.bold(task.identifier)}  ${task.title ?? colors.dim("(untitled)")}`);
  field("Status", task.status === "done" ? colors.green(task.status) : task.status);
  field("Board", board ? `${board.key} (${board.name})` : task.boardId);
  field("Stage", stage ? stage.name : "-");
  field(
    "Assignee",
    task.assignee ? `${task.assignee.username}${task.assignee.disabled ? " (disabled)" : ""}` : "-",
  );
  field("Priority", task.priority === "none" ? "-" : task.priority);
  if (task.dueAt) {
    const due = dueDisplay(task.dueAt, ctx.now, tz, timeFormat);
    field(
      "Due",
      `${toneColor(colors, due.tone)(due.text)} (${formatDueAbsolute(task.dueAt, tz, timeFormat)})`,
    );
  } else {
    field("Due", "-");
  }
  field("Labels", task.labels.length ? task.labels.map((label) => label.name).join(", ") : "-");
  const mentions = task.mentions ?? [];
  field(
    "Mentions",
    mentions.length
      ? mentions
          .map((mention) =>
            mention.deleted
              ? `${mention.text} (deleted)`
              : `${mention.identifier} ${mention.title ?? "(untitled)"}`.trim(),
          )
          .join(", ")
      : "-",
  );
  const dependsOn = task.dependsOn ?? [];
  const requiredBy = task.requiredBy ?? [];
  field("Depends on", dependsOn.length ? dependsOn.map((dep) => dep.identifier).join(", ") : "-");
  if (requiredBy.length) {
    field("Required by", requiredBy.map((dep) => dep.identifier).join(", "));
  }
  field(
    "Properties",
    properties.length
      ? properties
          .map((def) => `${def.name}: ${displayPropertyValue(def, task.properties?.[def.id])}`)
          .join(", ")
      : "-",
  );
  if (parent) field("Parent", `${parent.identifier}  ${parent.title ?? ""}`.trim());
  if (task.recurrence) field("Recurrence", task.recurrence);
  field(
    "Created",
    `${task.createdBy ? displayActor(task.createdBy) : "-"} at ${formatTimestamp(task.createdAt, tz, timeFormat)}`,
  );
  field("Updated", formatTimestamp(task.updatedAt, tz, timeFormat));
  if (task.completedAt) field("Completed", formatTimestamp(task.completedAt, tz, timeFormat));
  lines.push("");
  if (task.notes) {
    lines.push(colors.dim("Notes:"));
    for (const line of task.notes.split("\n")) lines.push(`  ${line}`);
  } else {
    lines.push(`${colors.dim("Notes:")} (none)`);
  }
  lines.push("");
  const attachments = task.attachments ?? [];
  if (attachments.length) {
    lines.push(colors.dim("Attachments:"));
    for (const { file } of attachments) {
      lines.push(`  ${printable(file.name)} (${formatBytes(file.size)})  ${colors.dim(printable(file.id))}`);
    }
    lines.push("");
  }
  if (subtasks.length > 0) {
    lines.push(colors.dim("Subtasks:"));
    lines.push(...renderTree(subtasks, colors));
  } else {
    lines.push(`${colors.dim("Subtasks:")} (none)`);
  }
  lines.push("");
  if (comments.comments.length > 0) {
    lines.push(
      colors.dim(
        `Comments (${comments.comments.length} of ${comments.total}${comments.total > comments.comments.length ? ", last 5" : ""}):`,
      ),
    );
    for (const comment of comments.comments) {
      const author = displayActor(comment.authorLabel);
      lines.push(
        `  ${colors.cyan(`@${author}`)} ${colors.dim(formatTimestamp(comment.createdAt, tz, timeFormat))}`,
      );
      for (const line of comment.body.split("\n")) lines.push(`    ${line}`);
      const suggestions = comment.suggestedAnswers ?? [];
      if (suggestions.length) {
        lines.push(`    ${colors.dim("suggestions:")} ${suggestions.join(", ")}`);
      }
    }
  } else {
    lines.push(`${colors.dim("Comments:")} (none)`);
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}
