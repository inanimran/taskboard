import { describe, expect, it, vi } from "vitest";
import {
  fetchAllOpenTasks,
  ReassignRollbackError,
  reassignTasksInBulk,
  undoReassignBatches,
} from "./reassignTasks";

describe("reassigning open tasks", () => {
  it("reassigns in one bulk request and undoes its batch", async () => {
    const bulk = vi.fn(async () => ({ batchId: "batch-1", tasks: 2 }));
    const undo = vi.fn(async () => ({ status: "undone", skipped: [], tasks: 2 }));
    const result = await reassignTasksInBulk(["t1", "t2", "t1"], "u-bob", bulk, undo);
    expect(bulk).toHaveBeenCalledWith({ ids: ["t1", "t2"], assigneeId: "u-bob" });
    expect(result).toEqual({ batchIds: ["batch-1"], tasks: 2 });
    expect(await undoReassignBatches(result.batchIds, undo)).toEqual({
      status: "undone",
      skipped: [],
      tasks: 2,
      restored: 2,
    });
    expect(undo).toHaveBeenCalledWith("batch-1");
  });

  it("splits above the bulk limit and undoes newest first", async () => {
    const ids = Array.from({ length: 5001 }, (_, index) => `t${index}`);
    const sizes: number[] = [];
    const bulk = vi.fn(async ({ ids: chunk }: { ids: string[] }) => {
      sizes.push(chunk.length);
      return { batchId: `batch-${sizes.length}`, tasks: chunk.length };
    });
    const undo = vi.fn(async (batchId: string) => ({ status: "undone", skipped: [], batchId }));
    const result = await reassignTasksInBulk(ids, null, bulk, undo);
    expect(sizes).toEqual([5000, 1]);
    expect(result.batchIds).toEqual(["batch-1", "batch-2"]);
    expect(result.tasks).toBe(5001);
    const order: string[] = [];
    await undoReassignBatches(result.batchIds, async (batchId) => {
      order.push(batchId);
      return { status: "undone", skipped: [] };
    });
    expect(order).toEqual(["batch-2", "batch-1"]);
  });

  it("rolls back earlier chunks and keeps the error when a later request fails", async () => {
    const ids = ["t1", "t2", "t3"];
    const bulk = vi
      .fn()
      .mockResolvedValueOnce({ batchId: "batch-1", tasks: 2 })
      .mockRejectedValueOnce(new Error("offline"));
    const undo = vi.fn(async () => ({ status: "undone", skipped: [] }));
    await expect(reassignTasksInBulk(ids, "u-bob", bulk, undo, { chunkSize: 2 })).rejects.toThrow("offline");
    expect(bulk).toHaveBeenCalledTimes(2);
    expect(undo).toHaveBeenCalledTimes(1);
    expect(undo).toHaveBeenCalledWith("batch-1");
  });

  it("reports tasks left moved when rolling back an earlier chunk fails", async () => {
    const ids = ["t1", "t2", "t3"];
    const bulk = vi
      .fn()
      .mockResolvedValueOnce({ batchId: "batch-1", tasks: 2 })
      .mockRejectedValueOnce(new Error("offline"));
    const undo = vi.fn(async () => {
      throw new Error("rollback failed");
    });
    const error = await reassignTasksInBulk(ids, "u-bob", bulk, undo, { chunkSize: 2 }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(ReassignRollbackError);
    expect(error).toMatchObject({ name: "ReassignRollbackError", movedTasks: 2 });
    expect((error as ReassignRollbackError).originalError).toMatchObject({ message: "offline" });

    const partial = vi
      .fn()
      .mockResolvedValueOnce({ batchId: "batch-1", tasks: 2 })
      .mockRejectedValueOnce(new Error("offline"));
    const partialUndo = vi.fn(async () => ({
      status: "partially_undone",
      skipped: ["assigneeId"],
      tasks: 2,
    }));
    await expect(
      reassignTasksInBulk(ids, "u-bob", partial, partialUndo, { chunkSize: 2 }),
    ).rejects.toMatchObject({ name: "ReassignRollbackError", movedTasks: 1 });
  });

  it.each([1, 3])("counts the %i of 3 tasks that stayed moved after a partial rollback", async (stayed) => {
    const bulk = vi
      .fn()
      .mockResolvedValueOnce({ batchId: "batch-1", tasks: 3 })
      .mockRejectedValueOnce(new Error("offline"));
    const undo = async () => ({
      status: "partially_undone",
      skipped: Array.from({ length: stayed }, () => "assigneeId"),
      tasks: 3,
    });
    await expect(
      reassignTasksInBulk(["t1", "t2", "t3", "t4"], "u-bob", bulk, undo, { chunkSize: 3 }),
    ).rejects.toMatchObject({ name: "ReassignRollbackError", movedTasks: stayed });
  });

  it("combines undo answers and reports how many tasks went back", async () => {
    expect(
      await undoReassignBatches(["a", "b"], async (id) =>
        id === "a"
          ? { status: "undone", skipped: [], tasks: 2 }
          : { status: "partially_undone", skipped: ["assigneeId"], tasks: 2 },
      ),
    ).toEqual({ status: "partially_undone", skipped: ["assigneeId"], tasks: 4, restored: 3 });
    expect(
      await undoReassignBatches(["a"], async () => ({
        status: "already_undone",
        skipped: [],
        tasks: 0,
      })),
    ).toEqual({
      status: "already_undone",
      skipped: [],
      tasks: 0,
      restored: 0,
    });
  });

  it("loads every open task across server pages", async () => {
    const pages = Array.from({ length: 3 }, (_, index) => ({
      tasks: [{ id: `t${index}` } as never],
      total: 3,
    }));
    const list = vi.fn(async ({ offset }: { offset: number }) => pages[offset] ?? { tasks: [], total: 3 });
    const { tasks, total } = await fetchAllOpenTasks("u-off", list, 1);
    expect(total).toBe(3);
    expect(tasks.map((task) => task.id)).toEqual(["t0", "t1", "t2"]);
    expect(list).toHaveBeenCalledTimes(3);
  });
});
