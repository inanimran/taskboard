import { expect, it } from "vitest";
import { quickAddProblem } from "./quickAddProblem";

const web = { name: "Website", archivedAt: null };

it("says why a column can't take a task", () => {
  const archived = { board: { ...web, archivedAt: "2026-12-01T00:00:00.000Z" }, deleted: false };
  expect(quickAddProblem({ list: "loaded", locked: archived })).toBe(
    "Website is archived. Unarchive it to add tasks.",
  );
  expect(quickAddProblem({ list: "loading", locked: archived })).toContain("is archived");
  expect(quickAddProblem({ list: "loaded", locked: { board: web, deleted: true } })).toContain("was deleted");
  expect(quickAddProblem({ list: "loaded", locked: { board: undefined, deleted: false } })).toContain(
    "still loading",
  );
});

it("tells boards that are missing from boards that are not there yet", () => {
  expect(quickAddProblem({ list: "loading" })).toContain("still loading");
  expect(quickAddProblem({ list: "failed" })).toContain("Could not load");
  expect(quickAddProblem({ list: "loaded" })).toContain("Create a board first");
});
