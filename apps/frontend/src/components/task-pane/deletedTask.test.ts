import { expect, it } from "vitest";
import { restoreRefusal } from "./deletedTask";

const here = { boardDeleted: false, parents: ["WEB-1", "WEB-12"] };

it("says when a task can't come back at all", () => {
  expect(restoreRefusal({ status: 404, message: "trash entry not found" }, here)).toMatchObject({
    final: true,
    reason: expect.stringContaining("no longer in Trash"),
  });
  expect(
    restoreRefusal({ status: 404, message: "trash entry not found" }, { ...here, boardDeleted: true }),
  ).toMatchObject({ final: true, reason: expect.stringContaining("board was deleted") });
});

it("names the parent to restore first", () => {
  const together = "This task was trashed with WEB-1; restore WEB-1 instead";
  expect(restoreRefusal({ status: 400, message: together }, here).parent).toBe("WEB-1");
  const alone = "restore the task first: it is in the trash";
  expect(restoreRefusal({ status: 409, message: alone }, here).parent).toBe("WEB-12");
});

it("passes on any other reason and leaves the button for another try", () => {
  expect(restoreRefusal({ status: 409, message: 'restore: "A" is an older occurrence.' }, here)).toEqual({
    reason: '"A" is an older occurrence.',
  });
});
