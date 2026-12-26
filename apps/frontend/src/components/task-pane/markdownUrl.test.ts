import { expect, it } from "vitest";
import { sanitizeMarkdownUrl } from "./markdownUrl";

it("rejects protocol-relative URLs and their backslash forms", () => {
  expect(sanitizeMarkdownUrl("//evil.example/x.png")).toBe("");
  expect(sanitizeMarkdownUrl("/\\evil.example/x.png")).toBe("");
  expect(sanitizeMarkdownUrl("\\evil.example/x.png")).toBe("");
  expect(sanitizeMarkdownUrl("/boards/x")).toBe("/boards/x");
  expect(sanitizeMarkdownUrl("#a")).toBe("#a");
});
