import { describe, expect, it } from "vitest";
import { settleFailedAddsOnFailure, settleFailedAddsOnSuccess, visibleFailedAdds } from "./failedAddsLogic";

const add = (id: string, text: string) => ({ id, text });

describe("failed quick adds while editing", () => {
  it("keeps the source add when an edited text fails again", () => {
    const original = add("a", "buy milk");
    const retried = add("b", "buy oat milk");
    expect(settleFailedAddsOnFailure([original], "a", retried)).toEqual([original, retried]);
  });

  it("replaces the source add when the same text fails again", () => {
    const original = add("a", "buy milk");
    const retried = add("b", "buy milk");
    expect(settleFailedAddsOnFailure([original], "a", retried)).toEqual([retried]);
  });

  it("keeps a new failure even when there is no source", () => {
    const first = add("a", "one");
    const second = add("b", "two");
    expect(settleFailedAddsOnFailure([first], null, second)).toEqual([first, second]);
  });

  it("removes the source only after the same text succeeds", () => {
    const original = add("a", "buy milk");
    expect(settleFailedAddsOnSuccess([original], "a", "buy milk")).toEqual([]);
    expect(settleFailedAddsOnSuccess([original], "a", "buy oat milk")).toEqual([original]);
  });

  it("hides the editing add only while its text is in the field", () => {
    const original = add("a", "buy milk");
    const other = add("b", "call mum");
    expect(visibleFailedAdds([original, other], { text: "buy milk", editingId: "a" })).toEqual([other]);
    expect(visibleFailedAdds([original, other], { text: "", editingId: "a" })).toEqual([original, other]);
    expect(visibleFailedAdds([original, other], { text: "something else", editingId: "a" })).toEqual([
      original,
      other,
    ]);
  });
});
