import { TaskboardApiError } from "@taskboard/client";
import { describe, expect, it, vi } from "vitest";
import { checkCompletionUndo } from "./completionUndo";

describe("completion undo check", () => {
  it("uses a cached task without asking the server", async () => {
    const fetchTask = vi.fn();
    await expect(checkCompletionUndo({ status: "done" }, fetchTask)).resolves.toEqual({ state: "done" });
    await expect(checkCompletionUndo({ status: "open" }, fetchTask)).resolves.toEqual({ state: "skip" });
    expect(fetchTask).not.toHaveBeenCalled();
  });

  it("asks the server for a task that is not cached", async () => {
    await expect(checkCompletionUndo(undefined, async () => ({ status: "done" }))).resolves.toEqual({
      state: "done",
    });
    await expect(checkCompletionUndo(undefined, async () => ({ status: "open" }))).resolves.toEqual({
      state: "skip",
    });
  });

  it("treats a missing task as nothing to undo and a failing server as a failed undo", async () => {
    await expect(
      checkCompletionUndo(undefined, async () => {
        throw new TaskboardApiError(404, "not_found", "Task not found");
      }),
    ).resolves.toEqual({ state: "skip" });
    for (const error of [
      new TaskboardApiError(0, "network", "Failed to fetch"),
      new TaskboardApiError(503, "unavailable", "Service unavailable"),
    ]) {
      await expect(
        checkCompletionUndo(undefined, async () => {
          throw error;
        }),
      ).resolves.toEqual({ state: "failed" });
    }
  });

  it("returns other errors for the existing toast", async () => {
    const error = new TaskboardApiError(403, "forbidden", "Not allowed");
    await expect(
      checkCompletionUndo(undefined, async () => {
        throw error;
      }),
    ).resolves.toEqual({ state: "error", error });
  });
});
