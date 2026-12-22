import { expect, it } from "vitest";
import { mergePresence } from "./presence";

const list = (text: string) => [...text];
const merge = (shown: string, items: string) =>
  mergePresence(mergePresence([], list(shown), String), list(items), String)
    .map(({ item, leaving }) => (leaving ? `-${item}` : item))
    .join(" ");

it("keeps leaving items in their old places", () => {
  expect(merge("abcd", "ad")).toBe("a -b -c d");
  expect(merge("ab", "b")).toBe("-a b");
  expect(merge("ab", "xab")).toBe("x a b");
  expect(merge("ab", "")).toBe("-a -b");
});
