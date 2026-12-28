import { expect, it } from "vitest";
import { sanitizeMarkdownUrl } from "./markdownUrl";

it("rejects protocol-relative URLs and their backslash forms", () => {
  expect(sanitizeMarkdownUrl("//evil.example/x.png")).toBe("");
  expect(sanitizeMarkdownUrl("/\\evil.example/x.png")).toBe("");
  expect(sanitizeMarkdownUrl("\\evil.example/x.png")).toBe("");
  expect(sanitizeMarkdownUrl("/boards/x")).toBe("/boards/x");
  expect(sanitizeMarkdownUrl("#a")).toBe("#a");
});

it("rejects ASCII control characters anywhere", () => {
  for (const control of ["\t", "\n", "\r", "\u0000", "\u007f"]) {
    expect(sanitizeMarkdownUrl(`/${control}/evil.example`)).toBe("");
    expect(sanitizeMarkdownUrl(`/boards${control}/x`)).toBe("");
    expect(sanitizeMarkdownUrl(`/boards/x${control}`)).toBe("");
    expect(sanitizeMarkdownUrl(`${control}/boards/x`)).toBe("");
    expect(sanitizeMarkdownUrl(`ht${control}tp://example.com`)).toBe("");
    expect(sanitizeMarkdownUrl(`java${control}script:alert(1)`)).toBe("");
    expect(sanitizeMarkdownUrl(`mailto:me${control}@example.com`)).toBe("");
    expect(sanitizeMarkdownUrl(`#a${control}b`)).toBe("");
  }
});

it("accepts only paths that stay on the placeholder origin", () => {
  expect(sanitizeMarkdownUrl("/b/WEB")).toBe("/b/WEB");
  expect(sanitizeMarkdownUrl("/b/WEB?x=1#notes")).toBe("/b/WEB?x=1#notes");
  expect(sanitizeMarkdownUrl("//evil.example")).toBe("");
  expect(sanitizeMarkdownUrl("///evil.example")).toBe("");
  expect(sanitizeMarkdownUrl("/\\evil.example")).toBe("");
  expect(sanitizeMarkdownUrl("/%5cevil.example")).toBe("/%5cevil.example");
});

it("keeps working links and mailto, and rejects unsafe schemes", () => {
  expect(sanitizeMarkdownUrl("https://example.com/a?b=1#c")).toBe("https://example.com/a?b=1#c");
  expect(sanitizeMarkdownUrl("http://example.com")).toBe("http://example.com");
  expect(sanitizeMarkdownUrl("mailto:me@example.com")).toBe("mailto:me@example.com");
  expect(sanitizeMarkdownUrl("mailto:me@example.com", false)).toBe("");
  expect(sanitizeMarkdownUrl("javascript:alert(1)")).toBe("");
  expect(sanitizeMarkdownUrl("JaVaScRiPt:alert(1)")).toBe("");
  expect(sanitizeMarkdownUrl("data:image/png;base64,AAAA", false)).toBe("");
  expect(sanitizeMarkdownUrl("notes/other")).toBe("");
});
