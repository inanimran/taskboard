import type { BoardProperty, Task } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import { boardFilterDefs } from "./filterDefs";
import {
  cardsQueryFor,
  clientCardFilter,
  filterCards,
  isRelatedSearch,
  isValidPropertyFilterValue,
  matchesPropertyFilter,
  matchesText,
  sortTasksByProperty,
  usableSearch,
} from "./filters";
import { activeFilterCount, EMPTY_FILTERS, parseBoardSearch, patchBoardSearch } from "./search";

const card = (id: string, title: string | null, labels: string[] = []) =>
  ({
    id,
    identifier: `WEB-${id}`,
    title,
    labels: labels.map((name) => ({ id: name, name, color: null })),
    priority: "none",
    dueAt: null,
    dependsOn: [],
    requiredBy: [],
    openDependencies: 0,
  }) as unknown as Task;

const property = (
  id: string,
  type: BoardProperty["type"],
  options: BoardProperty["options"] = [],
): BoardProperty =>
  ({
    id,
    boardId: "b1",
    name: id,
    type,
    options,
    position: 1000,
    showInList: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }) as BoardProperty;

const valued = (id: string, properties: Record<string, unknown>, fields: Partial<Task> = {}): Task =>
  ({
    ...card(id, id),
    position: 1000,
    createdAt: "2026-01-01T00:00:00.000Z",
    properties,
    ...fields,
  }) as unknown as Task;

const opts = { tz: "UTC", now: new Date("2026-01-01T00:00:00Z") };

describe("board property filter", () => {
  const area = property("area", "select", [
    { id: "o1", name: "Backend", color: null },
    { id: "o2", name: "Frontend", color: null },
  ]);
  const tags = property("tags", "multi_select", [
    { id: "t1", name: "Urgent", color: null },
    { id: "t2", name: "Ops", color: null },
  ]);
  const points = property("points", "number");
  const flag = property("flag", "checkbox");
  const note = property("note", "text");

  it("matches select, multi-select, number, checkbox and text values like the server", () => {
    const task = valued("1", { area: "o1", tags: ["t2", "t1"], points: 5, flag: false, note: " Hi " });
    expect(matchesPropertyFilter(task, area, "equals", "o1")).toBe(true);
    expect(matchesPropertyFilter(task, area, "equals", "Frontend")).toBe(false);
    expect(matchesPropertyFilter(task, area, "equals", "Backend")).toBe(true);
    expect(matchesPropertyFilter(task, tags, "equals", "t1")).toBe(true);
    expect(matchesPropertyFilter(task, tags, "equals", "Urgent")).toBe(true);
    expect(matchesPropertyFilter(task, tags, "equals", "o1")).toBe(false);
    expect(matchesPropertyFilter(task, points, "equals", "5")).toBe(true);
    expect(matchesPropertyFilter(task, points, "equals", "6")).toBe(false);
    expect(matchesPropertyFilter(task, flag, "equals", "false")).toBe(true);
    expect(matchesPropertyFilter(task, flag, "equals", "true")).toBe(false);
    expect(matchesPropertyFilter(task, note, "equals", "Hi")).toBe(true);
  });

  it("distinguishes empty values (checkbox false is set)", () => {
    const empty = valued("2", { flag: false, note: "", tags: [] });
    expect(matchesPropertyFilter(empty, flag, "is_not_empty", "")).toBe(true);
    expect(matchesPropertyFilter(empty, flag, "is_empty", "")).toBe(false);
    expect(matchesPropertyFilter(empty, note, "is_empty", "")).toBe(true);
    expect(matchesPropertyFilter(empty, tags, "is_empty", "")).toBe(true);
    expect(matchesPropertyFilter(valued("3", {}), area, "is_empty", "")).toBe(true);
  });

  it("applies the property filter in clientCardFilter with the other filters", () => {
    const tasks = [
      valued("1", { area: "o1" }, { title: "Fix login" }),
      valued("2", { area: "o2" }, { title: "Fix login" }),
      valued("3", {}, { title: "Fix login" }),
    ];
    const filter = clientCardFilter(
      { ...EMPTY_FILTERS, prop: "area", propOp: "equals", propVal: "o1" },
      opts,
      new Set(),
      [area],
    );
    expect(filterCards(tasks, filter).map((t) => t.id)).toEqual(["1"]);
  });

  it("counts the property filter in activeFilterCount but not sort", () => {
    const search = parseBoardSearch({
      prop: "area",
      propOp: "equals",
      propVal: "o1",
      sortProp: "points",
      sortDir: "desc",
    });
    const { view: _view, sortProp: _sortProp, sortDir: _sortDir, ...filters } = search;
    expect(filters.prop).toBe("area");
    expect(filters.propOp).toBe("equals");
    expect(filters.propVal).toBe("o1");
    expect(activeFilterCount(filters)).toBe(1);
    expect(search.sortProp).toBe("points");
    expect(search.sortDir).toBe("desc");
  });

  it("sends property filters always and sorting only in list view", () => {
    const filters = {
      ...EMPTY_FILTERS,
      prop: "area",
      propOp: "equals" as const,
      propVal: "o1",
    };
    expect(cardsQueryFor(filters, "2026-01-01", "board")).toEqual({
      status: "open",
      property: "area",
      propertyOp: "equals",
      propertyValue: "o1",
    });
    expect(cardsQueryFor(filters, "2026-01-01", "list", { prop: "points", dir: "desc" })).toEqual({
      status: "open",
      property: "area",
      propertyOp: "equals",
      propertyValue: "o1",
      sortByProperty: "points",
      sortDir: "desc",
    });
    const empty = { ...EMPTY_FILTERS, prop: "area", propOp: "is_empty" as const };
    expect(cardsQueryFor(empty, "2026-01-01", "list")).toEqual({
      status: "open",
      property: "area",
      propertyOp: "is_empty",
    });
  });

  it("sends the waiting and needs-you flags only while their filter is on", () => {
    expect(cardsQueryFor(EMPTY_FILTERS, "2026-01-01")).toEqual({ status: "open" });
    expect(cardsQueryFor({ ...EMPTY_FILTERS, waiting: "waiting" }, "2026-01-01")).toMatchObject({
      waiting: true,
    });
    expect(cardsQueryFor({ ...EMPTY_FILTERS, waiting: "ready" }, "2026-01-01")).toMatchObject({
      waiting: false,
    });
    const search = parseBoardSearch({ needsYou: true });
    expect(activeFilterCount(search)).toBe(1);
    expect(cardsQueryFor(search, "2026-01-01")).toEqual({ status: "open", needsYou: true });
  });
});

describe("board property sort", () => {
  const area = property("area", "select", [
    { id: "o1", name: "Backend", color: null },
    { id: "o2", name: "Frontend", color: null },
  ]);
  const points = property("points", "number");
  const flag = property("flag", "checkbox");

  it("sorts numbers ascending and descending with empty values last", () => {
    const tasks = [
      valued("a", { points: 10 }, { position: 1000 }),
      valued("b", {}, { position: 2000 }),
      valued("c", { points: 2 }, { position: 3000 }),
    ];
    expect(sortTasksByProperty(tasks, points, "asc").map((t) => t.id)).toEqual(["c", "a", "b"]);
    expect(sortTasksByProperty(tasks, points, "desc").map((t) => t.id)).toEqual(["a", "c", "b"]);
  });

  it("sorts select options by option name and checkbox false before true", () => {
    const selectTasks = [valued("a", { area: "o2" }), valued("b", { area: "o1" }), valued("c", {})];
    expect(sortTasksByProperty(selectTasks, area, "asc").map((t) => t.id)).toEqual(["b", "a", "c"]);
    const flagTasks = [valued("a", { flag: true }), valued("b", { flag: false }), valued("c", {})];
    expect(sortTasksByProperty(flagTasks, flag, "asc").map((t) => t.id)).toEqual(["b", "a", "c"]);
  });

  it("keeps stored position order for ties", () => {
    const tasks = [
      valued("a", { points: 1 }, { position: 3000 }),
      valued("b", { points: 1 }, { position: 1000 }),
      valued("c", { points: 1 }, { position: 2000 }),
    ];
    expect(sortTasksByProperty(tasks, points, "asc").map((t) => t.id)).toEqual(["b", "c", "a"]);
  });

  it("can compare using a frozen value so an edited row does not move", () => {
    const tasks = [valued("a", { points: 1 }), valued("b", { points: 2 }), valued("c", { points: 3 })];
    const sorted = sortTasksByProperty(tasks, points, "asc", {
      getValue: (task) => (task.id === "a" ? 99 : task.properties?.points),
    });
    expect(sorted.map((t) => t.id)).toEqual(["b", "c", "a"]);
  });
});

describe("board text filter", () => {
  it("matches every word against the title, identifier and labels", () => {
    const task = card("12", "Fix the login flow", ["Urgent"]);
    expect(matchesText(task, "login FIX")).toBe(true);
    expect(matchesText(task, "web-12")).toBe(true);
    expect(matchesText(task, "login urgent")).toBe(true);
    expect(matchesText(task, "login export")).toBe(false);
    expect(matchesText(card("3", null), "web-3")).toBe(true);
  });

  it("lists notes-only matches after the direct ones and keeps board order within each", () => {
    const tasks = [card("1", "Plan"), card("2", "Fix a"), card("3", "Draft"), card("4", "Fix b")];
    const opts = { tz: "UTC", now: new Date("2026-01-01T00:00:00Z") };
    const filter = clientCardFilter({ ...EMPTY_FILTERS, q: " fix " }, opts, new Set(["1", "4"]));
    expect(filterCards(tasks, filter).map((t) => t.id)).toEqual(["2", "4", "1"]);
    expect(clientCardFilter({ ...EMPTY_FILTERS, q: "  " }, opts, new Set())).toBeNull();
  });

  it("keeps earlier notes matches only while the text is a refinement", () => {
    expect(isRelatedSearch("fix", "Fixe")).toBe(true);
    expect(isRelatedSearch("fixed", "fix")).toBe(true);
    expect(isRelatedSearch("fix", "plan")).toBe(false);
    expect(isRelatedSearch("", "plan")).toBe(false);
  });
});

describe("property filter values from the URL", () => {
  const select = property("area", "select", [{ id: "o1", name: "Backend", color: null }]);

  it("accepts values the server can parse for each property type", () => {
    expect(isValidPropertyFilterValue(property("points", "number"), "equals", "12.5")).toBe(true);
    expect(isValidPropertyFilterValue(property("site", "url"), "equals", "https://a.test/x")).toBe(true);
    expect(isValidPropertyFilterValue(property("when", "date"), "equals", "2026-12-22")).toBe(true);
    expect(isValidPropertyFilterValue(property("flag", "checkbox"), "equals", "true")).toBe(true);
    expect(isValidPropertyFilterValue(select, "equals", "o1")).toBe(true);
    expect(isValidPropertyFilterValue(select, "equals", "backend")).toBe(true);
    expect(isValidPropertyFilterValue(property("notes", "text"), "equals", "hello")).toBe(true);
    expect(isValidPropertyFilterValue(property("points", "number"), "is_empty", "")).toBe(true);
  });

  it("rejects values that would make the cards request fail", () => {
    expect(isValidPropertyFilterValue(property("points", "number"), "equals", "notanumber")).toBe(false);
    expect(isValidPropertyFilterValue(property("points", "number"), "equals", "")).toBe(false);
    expect(isValidPropertyFilterValue(property("site", "url"), "equals", "example.com")).toBe(false);
    expect(isValidPropertyFilterValue(property("site", "url"), "equals", "ftp://a.test")).toBe(false);
    expect(isValidPropertyFilterValue(property("when", "date"), "equals", "tomorrow")).toBe(false);
    expect(isValidPropertyFilterValue(property("flag", "checkbox"), "equals", "yes")).toBe(false);
    expect(isValidPropertyFilterValue(select, "equals", "missing")).toBe(false);
    expect(isValidPropertyFilterValue(property("notes", "text"), "equals", "   ")).toBe(false);
  });
});

describe("board waiting filter", () => {
  it("parses, stores and counts the waiting filter in the URL search", () => {
    const waiting = parseBoardSearch({ waiting: "waiting" });
    expect(waiting.waiting).toBe("waiting");
    expect(activeFilterCount(waiting)).toBe(1);
    expect(parseBoardSearch({ waiting: "ready" }).waiting).toBe("ready");
    expect(parseBoardSearch({ waiting: "nope" }).waiting).toBeNull();
    expect(activeFilterCount(EMPTY_FILTERS)).toBe(0);
  });
});

describe("old links", () => {
  it("ignores the removed claim filter and drops it with the next change, keeping other keys", () => {
    const old = { claimed: "claimed", status: "all", task: "WEB-1" };
    expect(activeFilterCount(parseBoardSearch(old))).toBe(1);
    expect(patchBoardSearch(old, { due: "today" })).toEqual({ status: "all", task: "WEB-1", due: "today" });
    expect(patchBoardSearch(old, { status: "open" })).toEqual({ task: "WEB-1" });
  });
});

describe("filter chips", () => {
  const area = property("area", "select", [{ id: "o1", name: "Backend", color: null }]);
  const defsFor = (filters: Partial<typeof EMPTY_FILTERS>) =>
    boardFilterDefs({
      filters: { ...EMPTY_FILTERS, ...filters },
      labels: [],
      properties: [area],
      hasDependencies: false,
      hasQuestions: false,
    });

  it("offers dependencies and questions only when the board has any, or the filter is on", () => {
    expect(defsFor({}).map((d) => d.key)).toEqual(["priority", "labels", "due", "status", "property"]);
    expect(defsFor({ needsYou: true, waiting: "ready" }).map((d) => d.key)).toContain("needsYou");
    expect(defsFor({ needsYou: true, waiting: "ready" }).map((d) => d.key)).toContain("waiting");
  });
});

describe("usableSearch", () => {
  const filters = { ...EMPTY_FILTERS, prop: "effort", propVal: "3" };
  const sort = { prop: "effort", dir: "desc" } as const;
  const effort = property("effort", "number");

  it("asks for a filter and a sort by a property the board has", () => {
    expect(usableSearch(filters, sort, [effort])).toEqual({ filters, sort, drop: null });
  });

  it("drops both once their property is gone, and only then", () => {
    const gone = usableSearch(filters, sort, []);
    expect(gone.filters).toEqual(EMPTY_FILTERS);
    expect(gone.sort).toBeNull();
    const url = { prop: "effort", propVal: "3", sortProp: "effort", sortDir: "desc", due: "today" };
    expect(patchBoardSearch(url, gone.drop ?? {})).toEqual({ due: "today" });
    // Still loading, offline, or refused by the server.
    expect(usableSearch(filters, sort, undefined)).toEqual({ filters, sort, drop: null });
  });

  it("drops a value that does not fit and keeps the sort", () => {
    const result = usableSearch({ ...filters, propVal: "many" }, sort, [effort]);
    expect(result.drop).toEqual({ prop: null, propOp: "equals", propVal: "" });
    expect(result.sort).toBe(sort);
  });
});

describe("assignee filters", () => {
  const users = [
    { id: "u1", username: "alice", disabled: false },
    { id: "u2", username: "bob", disabled: false },
    { id: "u3", username: "ex.dev", disabled: true },
  ] as const;

  it("parses and writes assignee ids in the address", () => {
    const search = parseBoardSearch({ assignee: "me,unassigned,u2" });
    expect(search.assigneeIds).toEqual(["me", "unassigned", "u2"]);
    expect(activeFilterCount(search)).toBe(1);
    expect(patchBoardSearch({ assignee: "me,unassigned,u2" }, { assigneeIds: [] })).not.toHaveProperty(
      "assignee",
    );
    expect(patchBoardSearch({}, { assigneeIds: ["unassigned", "me"] }).assignee).toBe("unassigned,me");
  });

  it("sends sorted assignee ids to the cards query and searches names", () => {
    expect(
      cardsQueryFor({ ...EMPTY_FILTERS, assigneeIds: ["unassigned", "me", "u2"] }, "2026-01-01"),
    ).toEqual({ status: "open", assigneeId: ["me", "u2", "unassigned"] });
    const task = { ...card("1", "Fix login"), assignee: { id: "u2", username: "bob", disabled: false } };
    expect(matchesText(task as unknown as Task, "bob")).toBe(true);
    expect(matchesText(task as unknown as Task, "login bob")).toBe(true);
    expect(matchesText(task as unknown as Task, "alice")).toBe(false);
  });

  it("hides the assignee filter with one account, unless the address names one", () => {
    const base = {
      filters: EMPTY_FILTERS,
      labels: [],
      properties: [],
      hasDependencies: false,
      hasQuestions: false,
    };
    expect(boardFilterDefs(base).some((def) => def.key === "assignee")).toBe(false);
    expect(
      boardFilterDefs({ ...base, filters: { ...EMPTY_FILTERS, assigneeIds: ["me"] } }).some(
        (def) => def.key === "assignee",
      ),
    ).toBe(true);
    const def = boardFilterDefs({
      ...base,
      filters: { ...EMPTY_FILTERS, assigneeIds: ["me", "unassigned", "u3"] },
      multiUser: true,
      users: [...users],
      me: { id: "u1", username: "alice" },
      boardAssigneeIds: ["u3"],
    }).find((item) => item.key === "assignee");
    expect(def?.value).toBe("Me, Unassigned, ex.dev");
    expect(def?.options.map((option) => [option.label, option.user?.disabled ?? null])).toEqual([
      ["Me", null],
      ["Unassigned", null],
      ["bob", false],
      ["ex.dev", true],
    ]);
    expect(def?.searchable).toBe(false);
  });

  it("leaves out turned-off people who own no loaded task and makes large lists searchable", () => {
    const many = Array.from({ length: 11 }, (_, i) => ({
      id: `p${i}`,
      username: `person${String(i).padStart(2, "0")}`,
      disabled: i === 3,
    }));
    const def = boardFilterDefs({
      filters: { ...EMPTY_FILTERS, assigneeIds: ["me"] },
      labels: [],
      properties: [],
      hasDependencies: false,
      hasQuestions: false,
      multiUser: true,
      users: many,
      me: { id: "me-id", username: "me" },
    }).find((item) => item.key === "assignee");
    expect(def?.searchable).toBe(true);
    expect(def?.options.some((option) => option.user?.id === "p3")).toBe(false);
    expect(def?.options.some((option) => option.user?.id === "p10")).toBe(true);
  });
});
