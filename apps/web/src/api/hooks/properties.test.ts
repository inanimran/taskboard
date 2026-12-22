import type { BoardProperty } from "@taskboard/client";
import { describe, expect, it } from "vitest";
import {
  formatPropertyValue,
  mergePropertyPatch,
  optimisticReorderProperties,
  optimisticUpdateProperty,
  parsePropertyNumber,
  parsePropertyUrl,
  propertyValueIsEmpty,
  stripUrlScheme,
} from "./properties";
import { type CachedTask, matchesCardsQuery } from "./taskCaches";

const property = (fields: Partial<BoardProperty> & { id: string }): BoardProperty => ({
  boardId: "b1",
  name: fields.id,
  type: "text",
  options: [],
  position: 1000,
  showInList: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...fields,
});

describe("property value parsing", () => {
  it("parses numbers and rejects non-finite input", () => {
    expect(parsePropertyNumber("")).toEqual({ ok: true, value: null });
    expect(parsePropertyNumber("  ")).toEqual({ ok: true, value: null });
    expect(parsePropertyNumber(" 4 ")).toEqual({ ok: true, value: 4 });
    expect(parsePropertyNumber("-2.5")).toEqual({ ok: true, value: -2.5 });
    expect(parsePropertyNumber("0")).toEqual({ ok: true, value: 0 });
    expect(parsePropertyNumber("NaN").ok).toBe(false);
    expect(parsePropertyNumber("Infinity").ok).toBe(false);
    expect(parsePropertyNumber("12x").ok).toBe(false);
  });

  it("normalizes bare URLs and only accepts http or https", () => {
    expect(parsePropertyUrl("")).toEqual({ ok: true, value: null });
    expect(parsePropertyUrl("example.com")).toEqual({ ok: true, value: "https://example.com" });
    expect(parsePropertyUrl("https://example.com/a?b=1")).toEqual({
      ok: true,
      value: "https://example.com/a?b=1",
    });
    expect(parsePropertyUrl("ftp://example.com").ok).toBe(false);
    expect(parsePropertyUrl("http://").ok).toBe(false);
    expect(parsePropertyUrl("bad url").ok).toBe(false);
    expect(stripUrlScheme("https://example.com/a")).toBe("example.com/a");
    expect(stripUrlScheme("http://example.com")).toBe("example.com");
  });
});

describe("property formatting", () => {
  const select = property({
    id: "area",
    type: "select",
    options: [
      { id: "o1", name: "Backend", color: null },
      { id: "o2", name: "Frontend", color: "#3b82d6" },
    ],
  });
  const multi = property({
    id: "tags",
    type: "multi_select",
    options: [
      { id: "o1", name: "Backend", color: null },
      { id: "o2", name: "Frontend", color: "#3b82d6" },
      { id: "o3", name: "Ops", color: null },
    ],
  });

  it("formats each stored value for reading", () => {
    expect(formatPropertyValue(property({ id: "t" }), "hello")).toBe("hello");
    expect(formatPropertyValue(property({ id: "n", type: "number" }), 0)).toBe("0");
    expect(formatPropertyValue(property({ id: "c", type: "checkbox" }), false)).toBe("false");
    expect(formatPropertyValue(property({ id: "c", type: "checkbox" }), true)).toBe("true");
    expect(formatPropertyValue(select, "o2")).toBe("Frontend");
    expect(formatPropertyValue(select, "missing")).toBe("");
    expect(formatPropertyValue(multi, ["o3", "o1"])).toBe("Backend, Ops");
    expect(formatPropertyValue(property({ id: "d", type: "date" }), "2026-12-22")).toBeTruthy();
    expect(formatPropertyValue(property({ id: "u", type: "url" }), "https://x.test")).toBe("https://x.test");
  });

  it("treats null, empty strings and empty lists as empty but keeps false and zero", () => {
    expect(propertyValueIsEmpty(null)).toBe(true);
    expect(propertyValueIsEmpty(undefined)).toBe(true);
    expect(propertyValueIsEmpty("")).toBe(true);
    expect(propertyValueIsEmpty("   ")).toBe(true);
    expect(propertyValueIsEmpty([])).toBe(true);
    expect(propertyValueIsEmpty(false)).toBe(false);
    expect(propertyValueIsEmpty(0)).toBe(false);
    expect(propertyValueIsEmpty("x")).toBe(false);
  });
});

describe("property cache updates", () => {
  it("merges a task property patch and removes null, empty and empty-list values", () => {
    const current = { a: "one", b: 2, c: ["x"], d: false, keep: "yes" };
    const next = mergePropertyPatch(current, {
      a: null,
      b: "",
      c: [],
      d: true,
      zero: 0,
      off: false,
      list: ["p", "q"],
      empty: "  ",
    });
    expect(next).toEqual({ d: true, keep: "yes", zero: 0, off: false, list: ["p", "q"], empty: "  " });
    expect(current).toEqual({ a: "one", b: 2, c: ["x"], d: false, keep: "yes" });
  });

  it("updates a property's fields and options optimistically, keeping existing option ids", () => {
    const area = property({
      id: "p1",
      name: "Area",
      type: "select",
      options: [
        { id: "o1", name: "Backend", color: "#111111" },
        { id: "o2", name: "Frontend", color: null },
      ],
    });
    const other = property({ id: "p2", name: "Notes" });
    const before = [area, other];
    const after = optimisticUpdateProperty(before, "p1", {
      name: "Team",
      showInList: false,
      options: [{ id: "o1", name: "Server", color: "#111111" }, { name: "Ops" }],
    });
    expect(after?.[0]).toMatchObject({ id: "p1", name: "Team", showInList: false });
    expect(after?.[0]?.options).toHaveLength(2);
    expect(after?.[0]?.options[0]).toEqual({ id: "o1", name: "Server", color: "#111111" });
    expect(after?.[0]?.options[1]?.name).toBe("Ops");
    expect(after?.[0]?.options[1]?.id).toBeTruthy();
    expect(after?.[1]).toBe(other);
    expect(before[0]?.name).toBe("Area");
    expect(before[0]?.options).toHaveLength(2);
  });

  it("reorders properties only when every id is present once", () => {
    const a = property({ id: "a", position: 1000 });
    const b = property({ id: "b", position: 2000 });
    const c = property({ id: "c", position: 3000 });
    const before = [a, b, c];
    const after = optimisticReorderProperties(before, ["c", "a", "b"]);
    expect(after?.map((item) => [item.id, item.position])).toEqual([
      ["c", 1000],
      ["a", 2000],
      ["b", 3000],
    ]);
    expect(before.map((item) => item.id)).toEqual(["a", "b", "c"]);
    expect(optimisticReorderProperties(before, ["c", "c", "b"])).toBe(before);
    expect(optimisticReorderProperties(before, ["c", "a"])).toBe(before);
  });

  it("leaves filtered and property-sorted card lists to the server", () => {
    const card = {
      id: "t1",
      boardId: "b1",
      stageId: "s1",
      status: "open" as const,
      priority: "none" as const,
      labels: [],
      parentTaskId: null,
      dueAt: null,
      title: "Ship",
      properties: {},
    } as unknown as CachedTask;
    expect(matchesCardsQuery({ property: "p1", propertyOp: "is_not_empty" }, card, "UTC")).toBeUndefined();
    expect(matchesCardsQuery({ sortByProperty: "p1", sortDir: "asc" }, card, "UTC")).toBeUndefined();
    expect(matchesCardsQuery({ status: "open" }, card, "UTC")).toBe(true);
  });
});
