import { describe, expect, it } from "vitest";
import {
  duplicateTaskAction,
  duplicateTaskVersion,
  keepKnownDuplicateVersion,
  sameDuplicateTaskVersion,
} from "./duplicateTaskAction";

const task = (id: string, updatedAt: string, progress = { done: 0, total: 0 }) => ({
  id,
  updatedAt,
  progress,
});

describe("duplicate task version", () => {
  it("stays the same while the task and its subtasks are unchanged", () => {
    const root = task("t1", "2026-01-01T00:00:00.000Z");
    const sub = task("s1", "2026-01-01T00:00:00.000Z");
    const version = duplicateTaskVersion(root, [sub]);
    expect(sameDuplicateTaskVersion(version, duplicateTaskVersion(root, [sub]))).toBe(true);
    expect(duplicateTaskAction(version)).toBe(duplicateTaskAction(duplicateTaskVersion(root, [sub])));
  });

  it("treats unknown and known subtasks as unchanged when the root part is the same", () => {
    const root = task("t1", "2026-01-01T00:00:00.000Z");
    const sub = task("s1", "2026-01-01T00:00:00.000Z");
    const unknown = duplicateTaskVersion(root, undefined);
    const failed = duplicateTaskVersion(root, null);
    const known = duplicateTaskVersion(root, [sub]);
    expect(sameDuplicateTaskVersion(unknown, failed)).toBe(true);
    expect(sameDuplicateTaskVersion(unknown, known)).toBe(true);
    expect(sameDuplicateTaskVersion(known, unknown)).toBe(true);
    expect(
      sameDuplicateTaskVersion(unknown, duplicateTaskVersion(task("t1", "2026-01-01T00:00:01.000Z"), [sub])),
    ).toBe(false);
  });

  it("keeps the known subtask version after an unknown reading", () => {
    const root = task("t1", "2026-01-01T00:00:00.000Z");
    const sub = task("s1", "2026-01-01T00:00:00.000Z");
    const unknown = duplicateTaskVersion(root, undefined);
    const known = duplicateTaskVersion(root, [sub]);
    expect(keepKnownDuplicateVersion(unknown, known)).toEqual(known);
    expect(keepKnownDuplicateVersion(known, unknown)).toEqual(known);
    const edited = duplicateTaskVersion(root, [task("s1", "2026-01-01T00:00:01.000Z")]);
    expect(sameDuplicateTaskVersion(keepKnownDuplicateVersion(unknown, known), edited)).toBe(false);
  });

  it("changes when the task, its progress or a known subtask list changes", () => {
    const root = task("t1", "2026-01-01T00:00:00.000Z");
    const sub = task("s1", "2026-01-01T00:00:00.000Z");
    const base = duplicateTaskVersion(root, [sub]);
    expect(
      sameDuplicateTaskVersion(base, duplicateTaskVersion(task("t1", "2026-01-01T00:00:01.000Z"), [sub])),
    ).toBe(false);
    expect(
      sameDuplicateTaskVersion(
        base,
        duplicateTaskVersion(task("t1", "2026-01-01T00:00:00.000Z", { done: 1, total: 1 }), [sub]),
      ),
    ).toBe(false);
    expect(
      sameDuplicateTaskVersion(base, duplicateTaskVersion(root, [task("s1", "2026-01-01T00:00:01.000Z")])),
    ).toBe(false);
    expect(
      sameDuplicateTaskVersion(
        base,
        duplicateTaskVersion(root, [sub, task("s2", "2026-01-01T00:00:00.000Z")]),
      ),
    ).toBe(false);
    expect(sameDuplicateTaskVersion(base, duplicateTaskVersion(root, []))).toBe(false);
  });

  it("differs between tasks", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const one = duplicateTaskVersion(task("t1", at), undefined);
    const two = duplicateTaskVersion(task("t2", at), undefined);
    expect(sameDuplicateTaskVersion(one, two)).toBe(false);
    expect(duplicateTaskAction(one)).not.toBe(duplicateTaskAction(two));
  });
});
