import { describe, expect, it } from "vitest";
import { findMentions } from "./mentions";

describe("findMentions", () => {
  it("finds mention positions and skips code, links, escapes and words", () => {
    const cases: [string, string[]][] = [
      ["See @WEB-12 please", ["WEB-12"]],
      ["(@web-12), then @OPS-3.", ["web-12", "OPS-3"]],
      ["`@WEB-12`", []],
      ["``@WEB-12``", []],
      ["```\n@WEB-12\n```", []],
      ["~~~\n@WEB-12\n~~~", []],
      ["    @WEB-12", []],
      ["text\n\n    @WEB-12", []],
      ["- a\n\n    - see @WEB-1", ["WEB-1"]],
      ["1. step\n\n    more @WEB-1", ["WEB-1"]],
      ["- a\n\n      @WEB-12", []],
      ["- a\n\n    - nested\n\n        @WEB-12", ["WEB-12"]],
      ["- a\n\n    - nested\n\n          @WEB-12", []],
      ["[see @WEB-12](https://example.com)", []],
      ["[see](https://example.com/@WEB-12)", []],
      ["![alt @WEB-12](image.png)", []],
      ["<https://example.com/@WEB-12>", []],
      ["https://example.com/@WEB-12", []],
      ["\\@WEB-12", []],
      ["me@WEB-12", []],
      ["x@WEB-12", []],
      ["@WEB-12abc", []],
      ["@WEB-12_x", []],
      ["@WEB-012", ["WEB-012"]],
      ["`x` @WEB-1 and [@OPS-2](https://x/@OPS-3) and @TST-04", ["WEB-1", "TST-04"]],
      ["@LONGKEY-12", []],
    ];
    for (const [text, ids] of cases) {
      const found = findMentions(text);
      expect(
        found.map((item) => item.text),
        text,
      ).toEqual(ids);
      for (const match of found) {
        expect(text.slice(match.start, match.end)).toBe(match.raw);
        expect(match.raw).toBe(`@${match.text}`);
      }
    }
  });

  it("handles a 200 KB text in linear time", () => {
    const text = `${"word ".repeat(40_000)}@WEB-12${" [".repeat(20_000)}`;
    const start = performance.now();
    const found = findMentions(text);
    const elapsed = performance.now() - start;
    expect(found).toHaveLength(1);
    expect(found[0]?.identifier).toBe("WEB-12");
    expect(elapsed).toBeLessThan(500);
  });
});
