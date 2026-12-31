import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { type Ctx, ServiceError } from "@taskboard/core";
import { z } from "zod";
import { databaseErrorInfo } from "../../http";
import { log, withRequestId } from "../../log";

export const boardRef = z.string().min(1).describe("Board id or key.");
export const taskRef = z.string().min(1).describe("Task id or identifier.");
export const stageRef = z.string().min(1).describe("Stage id or name.");
export const labelRef = z.string().min(1).describe("Label id or name.");

function compact(value: unknown, path: string[] = [], keepEmpty = false): unknown {
  if (Array.isArray(value)) return value.map((item) => compact(item, path, keepEmpty));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const nextPath = [...path, key];
      const preserve =
        keepEmpty ||
        (nextPath.length >= 2 &&
          nextPath[nextPath.length - 2] === "details" &&
          nextPath[nextPath.length - 1] === "changes");
      if (
        !preserve &&
        (item === null || item === undefined || item === "" || (Array.isArray(item) && item.length === 0))
      ) {
        continue;
      }
      out[key] = compact(item, nextPath, preserve);
    }
    return out;
  }
  return value;
}

/** The workspace the key works in, for an agent that has several keys. */
export function workspaceOf({ workspace: { name, slug } }: Ctx) {
  return { name, slug };
}

export function textResult(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(compact(value)) }] };
}

/** What an answer carries besides its JSON: the text of a file, or a picture. */
class ContentResult {
  constructor(readonly result: CallToolResult) {}
}

export function contentResult(about: unknown, ...blocks: CallToolResult["content"]): ContentResult {
  return new ContentResult({ content: [...textResult(about).content, ...blocks] });
}

const MAX_ERROR_LENGTH = 1_000;

/** Errors repeat what was asked for, so that the agent sees its mistake; a whole text would only fill its context. */
export function toolError(message: string): CallToolResult {
  const text = message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH)}…` : message;
  return { isError: true, content: [{ type: "text", text }] };
}

/** Runs a tool body, turning expected failures into MCP tool error results instead of throws. */
export function runTool(fn: () => unknown | Promise<unknown>): Promise<CallToolResult> {
  return Promise.resolve()
    .then(fn)
    .then(
      (value) => (value instanceof ContentResult ? value.result : textResult(value)),
      (err: unknown) => {
        if (err instanceof ServiceError) {
          // The agent only hears that it does not work; whoever runs the server needs to know why.
          if (err.code === "unavailable" || err.code === "storage_full") {
            log.warn({ component: "mcp", err }, "tool failed");
          }
          return toolError(err.message);
        }
        if (err instanceof z.ZodError) {
          const issue = err.issues[0];
          const path = issue?.path.length ? `${issue.path.join(".")}: ` : "";
          return toolError(`${path}${issue?.message ?? "Invalid input"}`);
        }
        const databaseError = databaseErrorInfo(err);
        if (databaseError) {
          if (databaseError.status >= 500) {
            log.warn({ component: "mcp", err }, "database unavailable");
          }
          return toolError(databaseError.message);
        }
        log.error({ component: "mcp", err }, "tool failed");
        return toolError(withRequestId("Internal error"));
      },
    );
}
