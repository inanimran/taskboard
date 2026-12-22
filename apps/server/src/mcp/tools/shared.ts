import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { ServiceError } from "@taskboard/core";
import { z } from "zod";

export const boardRef = z.string().min(1).describe("Board id or key (e.g. WEB).");
export const taskRef = z.string().min(1).describe("Task id or identifier (e.g. WEB-12).");
export const stageRef = z
  .string()
  .min(1)
  .describe("Stage id or name on the board; pass board when the name exists on several boards.");
export const labelRef = z.string().min(1).describe("Label id or name on the board.");

export function textResult(value: unknown): CallToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

export function toolError(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

/** Runs a tool body, turning expected failures into MCP tool error results instead of throws. */
export function runTool(fn: () => unknown | Promise<unknown>): Promise<CallToolResult> {
  return Promise.resolve()
    .then(fn)
    .then(
      (value) => textResult(value),
      (err: unknown) => {
        if (err instanceof ServiceError) return toolError(err.message);
        if (err instanceof z.ZodError) {
          const issue = err.issues[0];
          const path = issue?.path.length ? `${issue.path.join(".")}: ` : "";
          return toolError(`${path}${issue?.message ?? "Invalid input"}`);
        }
        console.error("[mcp] tool failed", err);
        return toolError("Internal error");
      },
    );
}
